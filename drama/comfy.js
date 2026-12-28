// The user's browser contacts only its own loopback interface. No server URL
// proxy, credential forwarding or remote workflow discovery.
export function localAddress(raw) {
  if (!URL.canParse(raw)) throw new Error('请填写完整的本机 ComfyUI 地址。');
  const url = new URL(raw);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.port === '0'
  ) {
    throw new Error('请填写本机 ComfyUI 地址，例如 http://127.0.0.1:8188');
  }
  return url.origin;
}

export function readWorkflow(text) {
  let graph;
  try {
    graph = JSON.parse(text);
  } catch {
    throw new Error('工作流不是有效的 JSON。请从 ComfyUI 导出 API 格式。');
  }
  const nodes = Object.values(graph || {});
  if (
    Array.isArray(graph) ||
    !nodes.length ||
    !nodes.every((n) => typeof n?.class_type === 'string' && n.inputs && typeof n.inputs === 'object')
  )
    throw new Error('需要 ComfyUI 的 API 格式工作流，不能使用画布格式。');
  if (!JSON.stringify(nodes.map((n) => n.inputs)).includes('{{prompt}}'))
    throw new Error('请把正向提示词节点的文本改成 {{prompt}}。');
  return graph;
}

export function bindWorkflow(graph, values) {
  function bind(value) {
    if (Array.isArray(value)) return value.map(bind);
    if (value && typeof value === 'object')
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, bind(v)]));
    if (typeof value !== 'string') return value;
    const get = (key) => {
      if (!Object.hasOwn(values, key) || values[key] == null)
        throw new Error('缺少工作流参数或参考素材 {{' + key + '}}。');
      return values[key];
    };
    const exact = value.match(/^\{\{(\w+)\}\}$/u);
    return exact ? get(exact[1]) : value.replace(/\{\{(\w+)\}\}/gu, (_, key) => String(get(key)));
  }
  return Object.fromEntries(
    Object.entries(graph).map(([id, n]) => [id, { class_type: n.class_type, inputs: bind(n.inputs) }]),
  );
}

async function contact(address, path, signal, options = {}) {
  let res;
  try {
    res = await fetch(localAddress(address) + path, {
      ...options,
      signal,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new Error(
      '无法连接本机 ComfyUI。请检查端口和跨域设置，允许来源 ' + (globalThis.location?.origin || '本机短剧服务') + '。',
    );
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(
      'ComfyUI 请求失败（' + res.status + '）' + (data?.error?.message || '请检查工作流、模型与输出节点。'),
    );
  }
  return res;
}

export async function checkLocal(address, signal) {
  const status = await (await contact(address, '/system_stats', signal)).json();
  if (!status.system) throw new Error('此地址未返回 ComfyUI 设备信息。');
  return status.devices?.[0]?.name || 'ComfyUI';
}

function viewPath(file) {
  return (
    '/view?' +
    new URLSearchParams({ filename: file.filename, subfolder: file.subfolder || '', type: file.type || 'output' })
  );
}
export function mediaPath(book, workspace, filename = '') {
  if (!book || book === '.' || book === '..' || (filename && !/^[a-f0-9]{64}\.(jpg|webp|png|mp4|mp3)$/u.test(filename)))
    throw new Error('无效的短剧素材文件。');
  return (
    '/api/drama/projects/' +
    encodeURIComponent(book) +
    '/media' +
    (filename ? '/' + filename : '') +
    '?workspace=' +
    encodeURIComponent(workspace)
  );
}
export function mediaUrl(file) {
  if (file.type === 'drama') return mediaPath(file.book, file.workspace, file.filename);
  if (file.type === 'browser' && /^data:image\/(png|jpeg|webp);base64,/u.test(file.data)) return file.data;
  return localAddress(file.address) + viewPath(file);
}

export async function mediaBlob(file, signal) {
  if (file.type === 'drama' || file.type === 'browser') {
    const response = await fetch(mediaUrl(file), { signal, credentials: 'same-origin', redirect: 'error' });
    if (!response.ok) throw new Error('无法读取已保存的短剧素材，请检查登录状态和文件。');
    return response.blob();
  }
  return (await contact(file.address, viewPath(file), signal)).blob();
}

async function tailFrame(blob, signal) {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  const url = URL.createObjectURL(blob);
  try {
    signal.throwIfAborted();
    const frame = await new Promise((resolve, reject) => {
      const fail = () => reject(new Error('无法读取上段尾帧，请确认浏览器支持该视频编码。'));
      const stop = () => reject(signal.reason);
      signal.addEventListener('abort', stop, { once: true });
      video.onloadedmetadata = () => {
        video.currentTime = Math.max(0, video.duration - 0.04);
      };
      video.onseeked = () => {
        signal.removeEventListener('abort', stop);
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext('2d').drawImage(video, 0, 0);
        canvas.toBlob((data) => (data ? resolve(data) : fail()), 'image/png');
      };
      video.onerror = fail;
      video.src = url;
    });
    return frame;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function asInput(address, file, signal, tail = false, extract = tailFrame, loadFile = mediaBlob) {
  if (!file) throw new Error('工作流需要参考图。请先上传或生成对应角色或场景的参考图。');
  const data = await loadFile(file, signal);
  const blob = tail ? await extract(data, signal) : data;
  const form = new FormData();
  const ext = tail ? 'png' : file.filename.split('.').pop();
  form.append('image', blob, 'drama-' + crypto.randomUUID() + '.' + ext);
  const uploaded = await (await contact(address, '/upload/image', signal, { method: 'POST', body: form })).json();
  if (!uploaded.name) throw new Error('参考图传入本机工作流失败。');
  return [uploaded.subfolder, uploaded.name].filter(Boolean).join('/');
}

function sleep(signal) {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(id);
      reject(signal.reason);
    };
    const id = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, 1500);
    signal.addEventListener('abort', stop, { once: true });
  });
}

export function outputFile(record, kind, outputNode) {
  if (record.status?.status_str === 'error') throw new Error('ComfyUI 执行失败，请查看本机节点错误。');
  const outputs = outputNode ? [record.outputs?.[outputNode]] : Object.values(record.outputs || {}).reverse();
  const type = kind === 'image' ? /\.(png|jpg|jpeg|webp)$/i : /\.(mp4|webm|mov|mkv)$/i;
  const found = outputs
    .flatMap((o) => [...(o?.videos || []), ...(o?.gifs || []), ...(o?.images || [])])
    .find((f) => type.test(f?.filename) && f.type !== 'temp');
  if (!found)
    throw new Error('未找到已保存的' + (kind === 'image' ? '图片' : '视频') + '，请确认输出节点编号和文件格式。');
  return { filename: found.filename, subfolder: found.subfolder || '', type: 'output' };
}

export async function generateLocal(
  profile,
  {
    kind,
    prompt,
    negative,
    landscape,
    format,
    duration,
    refs = [],
    previous,
    signal,
    report,
    extract,
    resumeId,
    onQueued,
    loadFile,
  },
) {
  const address = localAddress(profile.address);
  let job = resumeId;
  if (!job) {
    const graph = readWorkflow(profile.workflow);
    const values = {
      prompt,
      negative,
      width: format?.width ?? (landscape ? profile.long : profile.short),
      height: format?.height ?? (landscape ? profile.short : profile.long),
      seed: crypto.getRandomValues(new Uint32Array(1))[0],
      duration,
      fps: profile.fps,
      frames: duration ? Math.round(duration * profile.fps) : undefined,
    };
    const names = new Set(
      [
        ...JSON.stringify(Object.values(graph).map((n) => n.inputs)).matchAll(
          /\{\{(first_frame|reference(?:_\d+)?)\}\}/gu,
        ),
      ].map((m) => m[1]),
    );
    for (const name of names) {
      report('正在传递' + (name === 'first_frame' && previous ? '上一段尾帧' : '参考图'));
      const frame = name === 'first_frame' && previous;
      const index = name.startsWith('reference_') ? Number(name.slice(10)) - 1 : 0;
      values[name] = await asInput(address, frame || refs[index], signal, !!frame, extract, loadFile);
    }
    const payload = bindWorkflow(graph, values);
    const queued = await (
      await contact(address, '/prompt', signal, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: payload, client_id: crypto.randomUUID() }),
      })
    ).json();
    if (!queued.prompt_id) throw new Error('本机工作流未接收此任务。');
    job = queued.prompt_id;
    await onQueued?.(job);
  }
  report('本机 ComfyUI 生成中 · ' + job.slice(0, 8));
  while (!signal.aborted) {
    await sleep(signal);
    const history = await (await contact(address, '/history/' + encodeURIComponent(job), signal)).json();
    const item = history[job];
    if (item) return { ...outputFile(item, kind, profile.outputNode), address, job };
  }
  signal.throwIfAborted();
}

// Only inspect nodes already present in the user's local API workflow.
// Do not send prompts or the workflow to the server to enumerate checkpoints.
export async function localModels(profile, signal) {
  const graph = readWorkflow(profile.workflow);
  const results = [];
  const cache = new Map();
  for (const [node, definition] of Object.entries(graph)) {
    const keys = Object.keys(definition.inputs).filter(
      (k) =>
        /^(?:ckpt|unet|model|lora|vae|clip|control_net|diffusion_model)_name\d*$/u.test(k) &&
        typeof definition.inputs[k] === 'string',
    );
    if (!keys.length) continue;
    const type = definition.class_type;
    if (!/^[\w.-]+$/u.test(type)) continue;
    if (!cache.has(type)) {
      const data = await (await contact(profile.address, '/object_info/' + encodeURIComponent(type), signal)).json();
      cache.set(type, data[type]?.input);
    }
    const meta = cache.get(type);
    for (const key of keys) {
      const spec = meta?.required?.[key] ?? meta?.optional?.[key];
      const choices = Array.isArray(spec?.[0]) ? spec[0] : spec?.[1]?.options;
      if (!Array.isArray(choices) || !choices.length) continue;
      const current = definition.inputs[key];
      results.push({
        node,
        key,
        label: type + ' #' + node + ' · ' + key,
        choices: [...new Set([current, ...choices.filter((value) => typeof value === 'string')])],
      });
    }
  }
  return results;
}

export function chooseModel(workflow, slot, index) {
  const graph = readWorkflow(workflow);
  if (!slot?.choices[index] || !Object.hasOwn(graph, slot.node) || !Object.hasOwn(graph[slot.node].inputs, slot.key))
    throw new Error('工作流已变更，请重新读取模型列表。');
  graph[slot.node].inputs[slot.key] = slot.choices[index];
  return JSON.stringify(graph, null, 2);
}
