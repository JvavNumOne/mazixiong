import { alignShot, restoreTrack, setTrack, takeName, trackOf } from './caption-sync.js';
import { askAction } from './action-dialog.js';
import { mediaUrl } from './comfy.js';
import { timeText } from './mix-timeline.js';
import { icon } from './icons.js';

const shotName = (j) => '第 ' + String(j + 1).padStart(2, '0') + ' 段';
function el(name, cls, ...items) {
  const item = document.createElement(name);
  item.className = cls;
  item.append(...items.filter((v) => v != null));
  return item;
}
const box = (cls, ...items) => el('div', cls, ...items);
const note = (text) => el('small', '', text);
function button(label, glyph, fn, cls = 'secondary') {
  const b = el('button', cls, icon(glyph), label);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
const action = (label, fn) => button(label, 'audio-lines', fn, 'primary');
const toggle = (text, checked, onChange) => {
  const input = el('input', '');
  input.type = 'checkbox';
  input.checked = checked;
  input.onchange = () => onChange(input.checked);
  return el('label', 'ccToggle', input, text);
};

export function captionTools({ e, episode, index, workspace, book, openPanel, commit, flush, current, locate, online }) {
  const indices = e.plan.map((_, i) => i);
  const usable = indices.filter((j) => e.mod[j].files?.[e.mod[j].take]?.type === 'drama' && takeName(e,j)?.endsWith('.mp4'));
  const existing = indices.filter((j) => trackOf(e, j));
  const last = existing.filter((j) => Object.hasOwn(trackOf(e,j), 'previous'))
    .sort((a, b) => trackOf(e, b).created - trackOf(e, a).created)[0];
  const problem = existing.filter((j) => trackOf(e,j).lines.some((l) => l.reason) || trackOf(e,j).extra);
  const failed = indices.filter((j) => takeName(e,j) && e.mod[j].captionError === takeName(e,j) && !trackOf(e,j));
  const endpoint = '/api/drama/projects/' + encodeURIComponent(book) +
    '/captions?workspace=' + encodeURIComponent(workspace) + '&episode=' + episode;
  const banner = box('ccStatus');
  const full = action('一键对齐整集', () => open(usable));
  const single = button('对齐' + shotName(index), 'rotate-ccw', () => open([index]));
  full.disabled = !online || !usable.length;
  single.disabled = !online || !usable.includes(index);
  const more = box('ccMore', toggle('新视频自动对齐', e.autoCaptions !== false, (v) => commit(() => e.autoCaptions = v)));
  if (problem.length)
    more.append(button(problem.length + ' 段待核对', 'scan-eye', () => open(problem, true), 'textBtn ccWarn'));
  if (last != null) more.append(button('恢复上一版', 'rotate-ccw', async () => {
    const changes = existing.filter((j) => trackOf(e, j).batch === trackOf(e, last).batch && Object.hasOwn(trackOf(e,j), 'previous'));
    if (await askAction({
      title: '恢复对齐前的字幕？', subject: '第 ' + (episode+1) + ' 集 · ' + changes.length + ' 段',
      description: '回到最近一次对齐前的文字和时间，之后对这些字幕的手动编辑也会撤回。',
      keep: '保留视频、原声、其他分段和字幕样式。', accept: '恢复字幕',
    }) && current()) commit(() => changes.forEach((j) => restoreTrack(e,j)));
  }, 'textBtn'));
  const root = box('ccTools',
    box('ccHeading', el('strong', '', icon('audio-lines'), '原声字幕对齐'),
      note(online ? '本机识别 · 已处理 ' + existing.length + ' / ' + indices.length + ' 段' : '请连接本机账号版')),
    box('ccActions', full, single), more, banner);
  if (!usable.length) banner.append(note('有本机视频后可按原声校时。'));
  else if (failed.length) banner.append(note(failed.map(shotName).join('、') + ' 自动对齐未完成，可单独重试。'));
  else if (usable.length < indices.length) banner.append(note('仅处理已生成的 ' + usable.length + ' 段，其余保留原字幕。'));
  let dialog, serial = 0;
  async function request(clips) {
    const known = !clips && e.edits.captionApplied ? '&known=' + encodeURIComponent(e.edits.captionApplied) : '';
    const response = await fetch(endpoint + known, { cache: 'no-store', credentials: 'same-origin',
      signal: AbortSignal.timeout(15000), ...(clips ? { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({clips}) } : {}) });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) throw Error(data?.message || '识别服务未连接，请检查短剧后台。');
    return data;
  }
  function watch(task, n) {
    if (!root.isConnected || !current() || serial !== n) return;
    if (!task.id || task.id === e.edits.captionApplied) {
      if (dialog?.open && dialog.waiting) fail(Error('识别任务已过期，请重新对齐。'));
      return;
    }
    full.disabled = !task.finished || !online || !usable.length;
    single.disabled = !task.finished || !online || !usable.includes(index);
    if (task.finished) {
      if (task.results.every((r) => r.filename !== takeName(e,r.index))) return;
      banner.replaceChildren(button('查看对齐结果 · ' + task.total + ' 段', 'scan-eye', () => open([], false, task), 'textBtn'));
      if (dialog?.open && dialog.waiting) review(task);
      return;
    }
    const bar = el('progress', '');
    bar.max = task.total;
    bar.value = task.completed;
    const status = () => box('ccProgress', '正在识别' + shotName(task.current) + ' · ' + task.completed + ' / ' + task.total, bar.cloneNode(true));
    banner.replaceChildren(status());
    if (dialog?.open && dialog.waiting) dialog.body.replaceChildren(status(), note('可关闭窗口，后台继续识别。完成后 30 分钟内可回到本页查看。'));
    setTimeout(() => {
      if (root.isConnected && serial === n) request().then((x) => {
        if (x.id !== task.id) throw Error('任务已变化，请重新查看。');
        watch(x,n);
      }).catch(fail);
    }, 850);
  }
  function fail(err) {
    full.disabled = !online || !usable.length;
    single.disabled = !online || !usable.includes(index);
    const message = err?.name === 'TypeError' ? '连接中断，请重新查看识别结果。' : err.message;
    const retry = button('刷新状态', 'refresh-cw', () => {
      const n = ++serial;
      request().then((t) => {
        if (!t.id || t.id === e.edits.captionApplied) throw Error('没有待查看的任务，请关闭窗口后重试。');
        watch(t,n);
      }).catch(fail);
    }, 'textBtn');
    (dialog?.open ? dialog.body : banner).replaceChildren(note(message), retry);
  }
  async function open(list, inspect = false, ready) {
    const body = box('ccReview', note('正在准备原声音轨…'));
    dialog = openPanel(inspect ? '核对字幕' : '原声字幕对齐',
      '第 ' + (episode+1) + ' 集 · ' + (inspect ? '点击原声试听，定位到字幕后可编辑' : '仅在本机处理，确认应用后更新字幕'), body);
    dialog.body = body;
    dialog.waiting = !inspect && !ready;
    dialog.classList.add('ccDialog');
    if (inspect) return review({ results: list.map((index) => ({index, filename:takeName(e,index)})) }, true);
    if (ready) return review(ready);
    const n = ++serial;
    try {
      full.disabled = single.disabled = true;
      await flush();
      if (!current()) return;
      const clips = list.map((index) => ({ index, filename: takeName(e,index) }));
      watch(await request(clips), n);
    } catch (err) { fail(err); }
  }

  function review(task, inspect = false) {
    const body = dialog.body;
    dialog.waiting = false;
    const audio = new Audio();
    let playing, end = 0;
    function stop() {
      audio.pause();
      if (playing) playing.setAttribute('aria-pressed', 'false');
      playing = null;
    }
    dialog.addEventListener('close', () => { stop(); audio.removeAttribute('src'); audio.load(); }, {once:true});
    audio.ontimeupdate = () => { if (audio.currentTime >= end) stop(); };
    audio.onended = stop;
    const rows = box('ccRows'), summary = box('ccSummary'), footer = box('ccFoot');
    let include = false, flagged = inspect, proposals = [];
    const submit = action('应用到时间轴', () => {
      if (!current() || !proposals.length || proposals.some((r) => takeName(e,r.index) !== r.filename))
        return fail(Error('已切换原片，请关闭窗口后重试。'));
      const now = Date.now();
      dialog.close();
      commit(() => {
        for (const { index, track } of proposals) {
          setTrack(e,index,{...track, created:now, batch:task.id});
          delete e.mod[index].captionError;
        }
        e.edits.captionApplied = task.id;
      }, true);
    });
    function draw() {
      stop();
      rows.replaceChildren();
      proposals = [];
      let errors = 0, count = 0, kept = 0, warnings = 0;
      for (const r of task.results) {
        const j = r.index;
        if (r.error || r.filename !== takeName(e,j)) {
          rows.append(box('ccWarn', shotName(j) + ' · ' + (r.error || '原片已更换，跳过此段')));
          errors++;
          continue;
        }
        const track = inspect ? trackOf(e,j) : alignShot(e,j,r.speech,include);
        proposals.push({ ...r, track });
        const section = box('ccGroup', el('strong', '', shotName(j)));
        const offset = e.plan.slice(0,j).reduce((sum,p) => sum+p[1],0);
        if (track.extra) {
          warnings++;
          section.append(box('ccWarn', '原声可能有额外内容 · ' + track.extra.slice(0,100)));
        }
        if (!track.lines.length && !flagged) section.append(note('无剧本台词，保留原声。'));
        for (const [k,line] of track.lines.entries()) {
          count++;
          if (line.locked || (line.manual && !include)) kept++;
          if (line.reason) warnings++;
          if (flagged && !line.reason) continue;
          const listen = button('试听', 'play', () => {
            const prior = playing;
            stop();
            if (prior === listen) return;
            playing = listen;
            listen.setAttribute('aria-pressed','true');
            audio.src = mediaUrl(e.mod[j].files[e.mod[j].take]);
            audio.currentTime = Math.max(0,line.start-0.2);
            end = line.end+0.15;
            audio.play().catch(() => { if (playing === listen) { stop(); listen.textContent = '无法试听'; } });
          }, 'textBtn');
          const info = box('ccPhrase', line.text);
          if (line.reason) info.append(el('small', 'ccWarn', line.reason + (line.heard ? ' · 听到「'+line.heard+'」' : '')));
          else if (line.locked || (line.manual && !include)) info.append(note(line.locked ? '已锁定' : '保留手调时间'));
          const actions = box('ccActions', listen);
          if (inspect) actions.append(button('定位','scan-eye',()=> { dialog.close(); locate(j,k); },'textBtn'));
          section.append(box('ccRow', el('time','',timeText(offset+line.start)+' – '+timeText(offset+line.end)), info, actions));
        }
        if (section.childElementCount > 1) rows.append(section);
      }
      if (!rows.childElementCount) rows.append(note('没有需要核对的字幕。'));
      summary.textContent = count + ' 条字幕 · ' + kept + ' 条受保护 · ' + warnings + ' 处待核对' +
        (errors ? ' · 跳过 ' + errors + ' 段' : '');
      submit.disabled = !proposals.length;
      submit.lastChild.textContent = '应用 ' + proposals.length + ' 段字幕';
    }
    const filters = box('ccMore',toggle('只看待核对', flagged, (v) => {flagged = v; draw();}));
    if (!inspect) filters.append(toggle('也校准手调时间（锁定除外）',false,(v) => {include = v; draw();}));
    footer.append(button(inspect ? '关闭' : '暂不应用','x',()=>dialog.close()));
    if (!inspect) footer.append(submit);
    body.replaceChildren(summary,filters,rows,footer);
    draw();
  }
  if (online && usable.length) request().then((t) => watch(t,0)).catch(() => {});
  return root;
}
