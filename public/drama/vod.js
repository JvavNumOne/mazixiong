// Tencent Cloud VOD. Only the explicit project override sends moving footage.
// Public rates in CNY per second or per picture, not account-specific discounts.
// https://cloud.tencent.com/document/product/266/95125
const all = ['reference', 'first', 'text'];
const single = ['first', 'text'];
const reference = ['reference'];
const hd = ['720P', '1080P'];
const full = [...hd, '2K', '4K'];
const vidu = [...full, '540P'];
function video(min, max, refs, modes, sizes, rates, sound, durations) {
  return { min, max, refs, modes, sizes, rates, sound, durations };
}

// Keep the first size as the default canvas for a new project.
const models = {
  'Vidu/q4-preview': video(3, 16, 15, ['reference', 'first'], vidu, [0.5938, 0.75, 1.1875, 2.4375, 0.2813]),
  'Kling/3.0-Omni': video(3, 15, 7, all, hd, [0.6, 0.8], [0.8, 1]),
  'Kling/3.0': video(3, 15, 1, single, hd, [0.6, 0.8], [0.9, 1.2]),
  'Kling/O1': video(3, 10, 7, all, hd, [0.6, 0.8]),
  'Kling/3.0-turbo': video(3, 15, 1, single, full, [0.8, 1, 1.2, 1.44]),
  'Vidu/q3': video(3, 16, 7, reference, vidu, [0.625, 0.782, 0.939, 1.127, 0.313]),
  'Vidu/q3-pro': video(3, 16, 1, single, vidu, [0.782, 0.938, 1.126, 1.351, 0.313]),
  'Vidu/q3-turbo': video(3, 16, 7, all, vidu, [0.313, 0.406, 0.487, 0.585, 0.125]),
  'Vidu/q3-drama': video(8, 12, 14, reference, ['1080P', '2K', '4K'], [0.875, 1.05, 1.26]),
  'Vidu/q2': video(1, 10, 7, ['reference', 'text'], full, [0.32, 0.82, 1.23, 1.845]),
  'GV/3.1': video(4, 8, 3, all, hd, [1.5, 1.5], [3, 3], [4, 6, 8]),
  'GV/3.1-fast': video(4, 8, 3, all, hd, [0.75, 0.75], [1.125, 1.125], [4, 6, 8]),
  'GV/3.1-lite': video(4, 8, 1, single, hd, [0.225, 0.375], [0.375, 0.6], [4, 6, 8]),
  'Hailuo/2.3': video(6, 10, 1, single, ['768P', '1080P'], [0.33, 0.58], null, [6, 10]),
  'PixVerse/v6': video(1, 15, 7, all, full, [0.264, 0.528, 0.634, 0.76], [0.352, 0.675, 0.81, 0.971]),
};
export const vodPresets = Object.keys(models);
const key = (p) => p.model + '/' + p.version;
const h3 = video(4, 15, 9, reference, ['768P', '1080P', '2K', '4K'], [0.5, 0.65, 0.8, 0.96]);
export const usesVideo = (p) =>
  p?.provider === 'tencent' && p.continuation === 'h3' && key(p) === 'Hailuo/H3' && p.mode === 'reference';
export function projectVideo(p, continuation) {
  if (continuation !== 'h3' || p?.provider !== 'tencent') return p;
  return { ...p, continuation, model: 'Hailuo', version: 'H3', mode: 'reference', max: h3.max, resolution: 'auto' };
}
export const vodRule = (p) => (usesVideo(p) ? h3 : p?.provider === 'tencent' ? models[key(p)] : undefined);

// Input video is billed at the OUTPUT tier. Free images reset for every shot.
export function continuationFee(tier, rows) {
  const i = h3.sizes.indexOf(tier);
  if (i < 0) return null;
  let seconds = 0,
    inputSeconds = 0,
    extra = 0;
  for (const row of rows) {
    seconds += row.seconds;
    if (row.input?.video) inputSeconds += Math.min(15, row.previousSeconds);
    extra += Math.max(0, (row.input?.files.length || 0) - 5);
  }
  if (!Number.isFinite(seconds + inputSeconds)) return null;
  const output = seconds * h3.rates[i],
    input = inputSeconds * (i < 2 ? 0.5 : 0.8);
  return {
    amount: '¥' + (output + input + extra * 0.2).toFixed(2),
    detail: [
      '生成 ' + seconds + ' 秒 ¥' + output.toFixed(2),
      inputSeconds && '参考视频约 ' + inputSeconds + ' 秒 ¥' + input.toFixed(2),
      extra && '超额图片 ' + extra + ' 张 ¥' + (extra * 0.2).toFixed(2),
    ]
      .filter(Boolean)
      .join(' · '),
  };
}

export function applyVideoPreset(p) {
  const rule = vodRule(p);
  if (!rule) return;
  p.max = rule.max;
  p.mode = rule.modes[0];
  if (!rule.sizes.includes(p.resolution)) p.resolution = 'auto';
  p.audio = 'auto';
}

export function videoBounds(p, resolution) {
  const rule = vodRule(p);
  if (!rule) return { min: 1, max: p?.max };
  if (p.model === 'GV' && p.mode === 'reference') return { min: 8, max: 8 };
  if (p.model === 'Hailuo' && p.version === '2.3' && resolution === '1080P') return { min: 6, max: 6 };
  return { min: rule.min, max: rule.max, durations: rule.durations };
}

export function videoError(p, seconds, resolution) {
  const rule = vodRule(p);
  const { min, max, durations } = videoBounds(p, resolution);
  if (rule && !rule.modes.includes(p.mode)) return '请重新选择该模型支持的视频输入方式';
  if (rule && resolution && resolution !== 'auto' && !rule.sizes.includes(resolution))
    return '当前视频模型不支持该分辨率';
  if (!Number.isInteger(seconds) || seconds < min) return '单段至少 ' + min + ' 秒';
  if (seconds > max) return '超过模型时长上限';
  if (durations && !durations.includes(seconds)) return '仅支持 ' + durations.join('、') + ' 秒';
  return '';
}

const images = {
  'GG/3.1': [0.5, 0.75, 1.12],
  'GG/3.0': [1, 1, 1.8],
  'GG/2.5': [0.3, 0.3, 0.3],
  'GG/3.1-lite': [0.252, 0.302, 0.363],
  'OG/image2_low': [0.045, 0.09, 0.15],
  'OG/image2_medium': [0.398, 0.803, 1.335],
  'OG/image2_high': [1.583, 3.21, 5.34],
  'Vidu/q2': [0.188, 0.25, 0.313],
  'Kling/3.0': [0.2, 0.2, 0.4],
  'Kling/3.0-Omni': [0.2, 0.2, 0.4],
  'Hunyuan/3.0': [0.2, 0.28, 0.36],
};

// Only enable portrait inputs on verified VOD image profiles. No implicit
// uploads to third-party relays or fallback to a different model.
export const portraitSupport = (p) =>
  p?.provider === 'tencent' && ['OG', 'GG'].includes(p.model) && Object.hasOwn(images, key(p));
export const portraitRate = (p) => (portraitSupport(p) && p.model === 'OG' ? 0.1 : 0);

function ratesFor(p, kind, tier) {
  if (p?.provider !== 'tencent') return [];
  const id = key(p);
  if (kind === 'image') {
    const rates = images[id];
    if (!rates) return [];
    if (tier === 'auto') return [rates[0], rates[2]];
    // VOD bills GG 3.1's sub-1K rate only for a short side <= 512px.
    const idx = ['720P', '1080P'].includes(tier) ? 0 : ['1K', '2K', '4K'].indexOf(tier);
    return [rates[idx]];
  }
  const rule = vodRule(p);
  if (!rule) return [];
  const i = rule.sizes.indexOf(tier);
  if (id === 'Vidu/q3-turbo' && p.mode !== 'reference') return [[0.375, 0.438, 0.526, 0.631, 0.25][i]];
  if (id === 'Vidu/q2' && p.mode === 'text') return [[0.32, 0.47, 0.7, 1.05][i]];
  if (!rule.sound || p.audio === 'Disabled') return [rule.rates[i]];
  if (p.audio === 'Enabled') return [rule.sound[i]];
  return [rule.rates[i], rule.sound[i]];
}

// Round once, after summing every billable second (or picture).
export function feeEstimate(p, kind, tier, units, portraits = 0) {
  const prices = [...new Set(ratesFor(p, kind, tier))];
  if (!prices.length || !prices.every(Number.isFinite) || !Number.isSafeInteger(units) || units < 0) return null;
  if (!Number.isInteger(portraits) || portraits < 0 || portraits > units) return null;
  const extra = kind === 'image' ? Math.round(portraitRate(p) * 10000) * portraits : 0;
  const totals = prices.map((rate) => (Math.round((Math.round(rate * 10000) * units + extra) / 100) / 100).toFixed(2));
  return {
    amount: '¥' + [...new Set(totals)].join('–'),
    rate: '¥' + prices.join('–') + '/' + (kind === 'image' ? '张' : '秒'),
    range: prices.length > 1,
  };
}
