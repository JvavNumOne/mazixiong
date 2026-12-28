import { presets, identifyPreset } from './model-presets.js';

const resource = '/api/v1/model-settings';
const urlHints = {
  openai: '不含 /chat/completions', responses: '不含 /responses',
  anthropic: '不含 /messages', gemini: '不含 /models/…',
};
const $ = id => document.getElementById(id);
const activeSource = settings => settings.source || (settings.enabled ? 'personal' : 'platform');
function normalize(value) {
  try {
    const raw = value.trim();
    if (!/^https:\/\/[^/]/i.test(raw) || /[\\?#\s]/.test(raw)) return '';
    const url = new URL(raw);
    if (url.username || url.password || url.port === '0') return '';
    return url.href.replace(/\/+$/, '');
  } catch { return ''; }
}

export function mountModelSettings({ cloud, setMode, toast, setupDrawer }) {
  const dialog = $('model-settings-dialog');
  const form = $('model-settings-form');
  const prefs = $('model-preferences');
  const codex = $('model-codex');
  const platform = $('model-platform');
  const personal = $('model-personal');
  const preset = $('model-preset');
  for (const label of ['国内服务', '国际服务', '其他']) {
    const group = document.createElement('optgroup');
    group.label = label;
    for (const [name, item] of Object.entries(presets)) {
      if (item.group === label) group.append(new Option(item.label, name));
    }
    if (group.childElementCount) preset.append(group);
  }
  const protocol = $('model-protocol');
  const address = $('model-base-url');
  const model = $('model-name');
  const key = $('model-api-key');
  const test = $('model-test');
  const save = $('model-save');
  const remove = $('model-remove');
  const keep = $('model-keep');
  const close = $('model-settings-close');
  const loading = $('model-settings-loading');
  const retry = $('model-settings-retry');
  const feedback = $('model-feedback');
  let saved, controller;
  let clearing = false;
  let statusVersion = 0;

  async function refreshStatus() {
    const version = ++statusVersion;
    try {
      const status = await cloud.request('/api/status');
      if (version === statusVersion) setMode(status);
    } catch { /* A later settings read or writing event supplies the model status. */ }
  }
  refreshStatus();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !dialog.open) refreshStatus();
  });

  function say(text, state = '') {
    feedback.dataset.state = state;
    feedback.textContent = text;
    if (state) dialog.scrollTop = dialog.scrollHeight;
  }
  function reuseAllowed() {
    const url = normalize(address.value);
    return saved.configured && protocol.value === saved.protocol && !!url && url === normalize(saved.baseUrl);
  }
  function updateHints() {
    const same = reuseAllowed();
    const service = presets[preset.value];
    key.required = !same;
    key.placeholder = same ? '已保存，留空沿用' : '请输入 API Key';
    $('model-key-hint').textContent = saved.configured && !same ? '更换地址或协议后请重新填写' : '加密保存，仅当前账号可用';
    $('model-url-hint').textContent = service.hint || urlHints[protocol.value];
    address.placeholder = service.placeholder || 'https://api.example.com/v1';
    $('model-name-hint').textContent = service.modelHint || '使用服务商提供的模型 ID';
    model.placeholder = service.modelPlaceholder || service.model || '请输入完整的模型 ID';
  }
  function render() {
    const active = activeSource(saved);
    const allowed = personal.checked && saved.available;
    const changed = form.elements['model-source'].value !== active;
    prefs.hidden = clearing;
    $('model-clear-confirm').hidden = !clearing;
    $('model-codex-panel').hidden = !codex.checked;
    $('model-platform-card').hidden = $('model-platform-note').hidden = !platform.checked;
    $('model-personal-fields').hidden = !allowed;
    $('model-unavailable').hidden = !personal.checked || allowed;
    $('model-running-note').hidden = personal.checked ? !allowed : !changed;
    remove.hidden = clearing || !personal.checked || !saved.configured;
    keep.hidden = !clearing;
    test.hidden = clearing || !allowed;
    if (clearing) save.textContent = '确认清除';
    else if (allowed) save.textContent = changed ? '保存并启用' : '保存设置';
    else if (codex.checked && changed) save.textContent = '启用本机 Codex';
    else if (platform.checked && changed) save.textContent = '切回平台';
    else save.textContent = '完成';
    save.classList.toggle('clearing', clearing);
    updateHints();
    say('');
  }
  function busy(action) {
    prefs.disabled = test.disabled = remove.disabled = keep.disabled = save.disabled = !!action;
    close.disabled = action === 'save';
    test.textContent = action === 'test' ? '测试中…' : '测试连接';
    if (action === 'save') save.textContent = clearing ? '清除中…' : '保存中…';
  }
  function errorText(error) {
    return error.status && error.message ? error.message : '暂时无法连接码字熊，请检查网络后重试。';
  }

  async function open() {
    setupDrawer();
    if (!dialog.open) dialog.showModal();
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    form.hidden = retry.hidden = true;
    loading.hidden = false;
    loading.textContent = '正在读取设置…';
    try {
      const result = await cloud.request(resource, { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
      if (signal.aborted) return;
      if (!result?.status) throw new Error();
      saved = result;
      ++statusVersion;
      setMode(saved.status);
      form.reset();
      const current = saved.configured ? saved : presets.deepseek;
      preset.value = identifyPreset(normalize(current.baseUrl));
      protocol.value = current.protocol;
      address.value = current.baseUrl;
      model.value = current.model;
      key.value = '';
      const active = activeSource(saved);
      const hasCodex = saved.codexAvailable === true;
      $('model-codex-option').hidden = codex.disabled = !hasCodex;
      $('model-codex-flag').textContent = active === 'codex' ? '当前使用 · 本机登录' : '本机登录';
      $('model-codex-key-note').hidden = !saved.configured;
      if (active === 'codex' && hasCodex) codex.checked = true;
      else if (active === 'personal') personal.checked = true;
      else platform.checked = true;
      const hosted = saved.platform || (active === 'platform' ? saved.status : null);
      const live = hosted?.mode === 'live';
      const flag = active === 'platform' ? '当前使用' : '切换至平台';
      $('model-platform-flag').textContent = live && hosted.provider ? flag + ' · ' + hosted.provider : flag;
      const name = $('model-platform-name');
      name.textContent = name.title = live ? hosted.model || hosted.provider || '码字熊默认模型'
        : hosted ? '平台暂未接入模型' : '码字熊默认模型';
      $('model-platform-info').textContent = live ? '按实际用量扣除码字熊积分'
        : hosted ? (hasCodex ? '可使用本机 Codex 或个人 API Key 写作。' : '使用实时 AI 写作，请启用个人 API Key。')
        : '由码字熊提供模型服务';
      $('model-platform-note').textContent = saved.configured
        ? '使用平台时仍会保留个人配置，随时可切回个人 API Key。'
        : '也可以选择「个人 API Key」，接入自己的服务商和模型。';
      clearing = false;
      busy('');
      render();
      if (saved.status.mode === 'unavailable') say(saved.status.message, 'error');
      loading.hidden = true;
      form.hidden = false;
    } catch (error) {
      if (signal.aborted) return;
      loading.textContent = errorText(error);
      retry.hidden = false;
    }
  }

  function invalid(control, message) {
    control.focus();
    say(message, 'error');
  }
  function readSettings() {
    const baseUrl = normalize(address.value);
    if (!baseUrl) return invalid(address, '请填写公网 HTTPS 基础地址，不能包含账号、密码、参数或片段。');
    if (/\/(?:chat\/completions|responses|messages|models\/[^/]+:(stream)?generatecontent)$/i.test(baseUrl)) {
      return invalid(address, '请去掉末尾的接口路径，码字熊会自动添加。');
    }
    if (!model.value.trim()) return invalid(model, '请填写服务商提供的模型 ID。');
    const apiKey = key.value.trim();
    if (!apiKey && !reuseAllowed()) return invalid(key, '请填写当前服务的 API Key。');
    if (apiKey && !/^[!-~]+$/.test(apiKey)) return invalid(key, '密钥不能包含空格、中文或换行。');
    return { baseUrl, protocol: protocol.value, model: model.value.trim(), ...(apiKey && { apiKey }) };
  }

  async function submit(testing) {
    if (!saved || prefs.disabled) return;
    const active = activeSource(saved);
    let body;
    if (!clearing) {
      if (personal.checked) {
        if (!saved.available) return dialog.close();
        const config = readSettings();
        if (!config) return;
        // An unchanged save should not advance the revision and interrupt an active run.
        if (!testing && active === 'personal' && reuseAllowed() && config.model === saved.model && !config.apiKey) {
          return dialog.close();
        }
        body = testing ? config : { enabled: true, ...config };
      } else if (codex.checked && saved.codexAvailable === true && active !== 'codex') {
        body = { source: 'codex' };
      } else if (platform.checked && active !== 'platform') {
        body = { enabled: false };
      } else return dialog.close();
    }
    const { signal } = controller;
    busy(testing ? 'test' : 'save');
    say('');
    try {
      const result = await cloud.request(testing ? resource + '/test' : resource, {
        method: testing ? 'POST' : clearing ? 'DELETE' : 'PUT',
        body,
        signal: AbortSignal.any([signal, AbortSignal.timeout(testing ? 60000 : 15000)]),
      });
      if (signal.aborted) return;
      if (testing) {
        if (!result?.ok) throw new Error();
        say('连接成功，模型已响应。', 'success');
      } else {
        if (!result?.status) throw new Error();
        ++statusVersion;
        setMode(result.status);
        dialog.close();
        const source = activeSource(result);
        if (clearing) toast('已清除个人配置，当前使用' + (source === 'codex' ? '本机 Codex' : '码字熊平台'));
        else if (source === 'codex') toast('已启用本机 Codex，使用 ChatGPT 账号额度');
        else toast(source === 'personal' ? '已启用个人模型，写作不扣码字熊积分' : '已切回码字熊平台');
      }
    } catch (error) {
      if (signal.aborted) return;
      render();
      say(errorText(error), 'error');
    } finally {
      if (!signal.aborted) busy('');
    }
  }

  form.addEventListener('input', () => say(''), true);
  for (const option of form.querySelectorAll('[name="model-source"]')) option.addEventListener('change', render);
  preset.addEventListener('change', () => {
    const choice = presets[preset.value];
    protocol.value = choice.protocol;
    address.value = choice.baseUrl;
    model.value = choice.model;
    targetChanged();
  });
  function targetChanged() {
    // A pasted secret belongs to the endpoint it was entered for, never the next endpoint.
    const hadKey = !!key.value;
    key.value = '';
    updateHints();
    if (hadKey) say('接口已更改，请重新填写该服务的密钥。');
  }
  address.addEventListener('input', targetChanged);
  address.addEventListener('change', () => {
    const url = normalize(address.value);
    if (url) {
      const match = identifyPreset(url);
      // Identify regional and dedicated endpoints only once the edit is complete.
      if (match !== 'custom' || presets[preset.value].baseUrl) preset.value = match;
      updateHints();
    }
  });
  protocol.addEventListener('change', targetChanged);
  form.addEventListener('submit', event => { event.preventDefault(); submit(false); });
  test.addEventListener('click', () => submit(true));
  remove.addEventListener('click', () => { clearing = true; render(); keep.focus(); });
  keep.addEventListener('click', () => { clearing = false; render(); remove.focus(); });
  retry.addEventListener('click', open);
  close.addEventListener('click', () => dialog.close());
  window.addEventListener('pagehide', () => { key.value = ''; });
  dialog.addEventListener('cancel', event => { if (close.disabled) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    controller?.abort();
    key.value = '';
    saved = undefined;
  });
  for (const trigger of document.querySelectorAll('[data-model-settings]')) {
    trigger.hidden = trigger.disabled = false;
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-controls', dialog.id);
    trigger.addEventListener('click', open);
  }
}
