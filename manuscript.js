import { volumeFor } from './volume-data.js';

export function chapterOrdinal(index) {
  const number = index + 1;
  const digits = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  if (number < 10) return digits[number];
  if (number >= 100) return String(number);
  const tens = Math.floor(number / 10);
  return (tens === 1 ? '' : digits[tens]) + '十' + digits[number % 10];
}

export function volumeHeading(book, chapter) {
  const volume = volumeFor(book, chapter);
  if (!volume) return '';
  return '第' + chapterOrdinal(book.volumes.indexOf(volume)) + '卷 · ' + volume.title;
}

// Chapter numbers are globally stable for links and the jump-to-chapter command.
// Empty volumes and private planning notes never leak into exported prose.
export function manuscriptText(book) {
  const parts = [book.title];
  let previous;
  for (const [index, chapter] of book.chapters.entries()) {
    const volume = volumeFor(book, chapter);
    if (volume && previous !== volume) parts.push(volumeHeading(book, chapter));
    if (!volume && previous) parts.push('未分卷');
    previous = volume;
    const ordinal = '第' + chapterOrdinal(index) + '章';
    const title = chapter.title === ordinal ? ordinal : ordinal + '  ' + chapter.title;
    parts.push(title + '\n\n' + chapter.body.trim());
  }
  return parts.join('\n\n');
}
