// A single, full-resolution transparent layer drives the preview and the
// exported frame. The editor's outline and handles never enter this layer.
const styles = {
  film: ['#ffffff', '#100e16', 0.085, 0.01, '#000d'],
  ink: ['#ffe6b5', '#391f17', 0.055, 0.08, '#231308'],
  night: ['#fffefd', '', 0, 0.01, ''],
  spring: ['#b2ffe5', '#0b3933', 0.11, 0.01, '#082e2e'],
  peach: ['#ffdeec', '#63204b', 0.11, 0.01, '#9b336a'],
  punch: ['#ffdf62', '#100f13', 0.15, 0.05, '#160f18'],
};
function rows(ctx, line, max) {
  const result = [];
  for (const para of line.split(/\r?\n/)) {
    const chars = Array.from(para);
    if (!chars.length) {
      result.push('');
      continue;
    }
    // Balance line widths while keeping punctuation with the preceding word.
    const target = Math.min(
      max,
      ctx.measureText(para).width / Math.max(1, Math.ceil(ctx.measureText(para).width / max)) +
        ctx.measureText('字').width * 0.6,
    );
    let row = '';
    for (const ch of chars) {
      const trial = row + ch;
      const width = ctx.measureText(trial).width;
      if (row && (width > max || (width > target && !/[，。！？、：；…,.!?》」”）]/u.test(ch)))) {
        result.push(row.trim());
        row = '';
      }
      row += ch;
    }
    if (row) result.push(row.trim());
  }
  return result;
}
export function paintFilmCaption(canvas, format, settings, line) {
  const { width: w, height: h } = format;
  const { style, width, bottom, size } = settings;
  const [fill, stroke, weight, space, shadow] = styles[style] || styles.film;
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const box = (w * width) / 100;
  let font = (Math.min(h * 0.063, w * 0.064) * size) / 100,
    lines,
    height;
  do {
    ctx.font =
      '700 ' +
      font +
      'px ' +
      (style === 'ink' ? '"Songti SC","STSong",serif' : '"PingFang SC","Microsoft YaHei",sans-serif');
    ctx.letterSpacing = space * font + 'px';
    lines = rows(ctx, line, Math.max(font, box - font * 1.12));
    height = (lines.length * 1.4 + 0.6) * font;
    if (height <= h * 0.94) break;
    font *= 0.91;
  } while (font > 1);
  const inset = Math.min((h * bottom) / 100, h * 0.98 - height);
  const top = h - inset - height;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  for (const [i, str] of lines.entries()) {
    const y = top + (1 + i * 1.4) * font;
    if (!str) continue;
    ctx.save();
    if (style === 'night') {
      const tw = ctx.measureText(str).width + font * 0.6;
      ctx.fillStyle = '#0a0715d9';
      ctx.beginPath();
      ctx.roundRect((w - tw) / 2, y - font * 0.67, tw, font * 1.34, font * 0.22);
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = weight * font;
      ctx.shadowBlur = font * (style === 'punch' ? 0.025 : 0.18);
      ctx.shadowColor = shadow;
      ctx.shadowOffsetY = font * 0.1;
      if (style === 'punch' || style === 'peach') ctx.shadowOffsetX = font * 0.07;
      ctx.strokeText(str, w / 2, y);
      ctx.shadowColor = 'transparent';
    }
    ctx.fillStyle = fill;
    ctx.fillText(str, w / 2, y);
    ctx.restore();
  }
  return { height: height / h, bottom: inset / h };
}

export async function captionLayers(format, settings, lines, progress) {
  const canvas = document.createElement('canvas'),
    layers = [];
  await document.fonts.ready;
  let size = 0;
  for (const [i, line] of ['', ...lines.map((c) => c.subtitle)].entries()) {
    paintFilmCaption(canvas, format, settings, line);
    const png = canvas.toDataURL('image/png').split(',')[1];
    if (!png || (size += png.length) > 55 * 1024 * 1024)
      throw Error('字幕图层过大，请缩短过长的字幕或降低输出分辨率。');
    layers.push(png);
    if (i % 4 === 0) {
      progress(i, lines.length);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  canvas.width = canvas.height = 1;
  return layers;
}
