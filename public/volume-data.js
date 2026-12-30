// Chapters refer to volumes by stable id. Existing ungrouped chapters must
// stay ungrouped, even when the author later creates a first volume.
export const maxVolumes = 128;
const list = book => Array.isArray(book?.volumes) ? book.volumes : [];
const words = n => Number.isSafeInteger(n) && n > 0 ? n : 0;
const clip = (s, max) => typeof s === 'string' ? s.trim().slice(0, max) : '';

export function volumeFor(book, chapter) {
  return chapter?.volumeId ? list(book).find(v => v?.id === chapter.volumeId) : undefined;
}

export function defaultVolumeId(book) {
  return volumeFor(book, book?.chapters?.at(-1))?.id || list(book)[0]?.id || '';
}

export function volumeTarget(book) {
  const volumes = list(book);
  return volumes.every(v => words(v?.targetWords)) ? volumes.reduce((n, v) => n + v.targetWords, 0) : 0;
}

export function volumeProgress(book, chapter) {
  const volume = volumeFor(book, chapter);
  if (!volume) return;
  const volumes = list(book);
  const index = volumes.indexOf(volume);
  let written = 0, chapterNumber = 0;
  for (const item of book.chapters) {
    if (item.volumeId === volume.id) {
      chapterNumber++;
      written += item._characterCount ?? (item.body || '').replace(/[^\p{L}\p{N}]/gu, '').length;
    }
    if (item.id === chapter.id) break;
  }
  const target = words(volume.targetWords);
  const title = clip(volume.title, 28);
  const prompt = [
    `第 ${index + 1} / ${volumes.length} 卷《${title}》，本卷第 ${chapterNumber} 章。卷内已写 ${written} 字` +
      (target ? `，本卷计划约 ${target} 字。` : '。'),
    volume.goal && '本卷目标　' + clip(volume.goal, 110),
    volume.ending && '本卷收束条件　' + clip(volume.ending, 110),
    '卷纲是未来安排。以已写事实与章纲为准，本章只推进眼前的选择及后果，不能把卷末当成章末。',
    target && written < target * 0.7 && '本卷仍有充足篇幅，展开重要选择、人物变化和胜负带来的后果。铺垫成熟就兑现，勿为凑足篇幅拖延卷末关键事件。',
    target && written >= target * 0.9 && '本卷接近目标篇幅，优先兑现本卷承诺。用正文核实是否收束，不能仅凭字数转卷。',
  ].filter(Boolean).join('\n');
  return { volume, stage: index + 1, written, target, chapterNumber, prompt };
}
