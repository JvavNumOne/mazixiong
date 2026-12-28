// Keep parsing local to the file picker. The caller chooses where to save the
// result after preview, and owns book IDs, chapter IDs and account metadata.
const maxFileSize = 24 * 1024 * 1024;
const fileLimit = '原文文件不能超过 24 MiB，请按卷拆分后再导入。';
const binary = '文件含有二进制内容，请先另存为 TXT 或 Markdown 纯文本。';

function decode(bytes) {
  if (bytes.byteLength > maxFileSize) throw new Error(fileLimit);
  const [a, b, c] = bytes;
  const bom = a === 0xff && b === 0xfe ? 'UTF-16LE' :
    a === 0xfe && b === 0xff ? 'UTF-16BE' :
    a === 0xef && b === 0xbb && c === 0xbf ? 'UTF-8' : '';
  const signature = String.fromCharCode(...bytes.subarray(0, 8));
  if (/^(?:%PDF-|PK\x03\x04|GIF8[79]a|RIFF|\x89PNG|\xff\xd8\xff|\x1f\x8b|Rar!)/u.test(signature))
    throw new Error(binary);
  for (const encoding of bom ? [bom] : ['UTF-8', 'GB18030']) {
    let text;
    try {
      text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      continue;
    }
    if (/[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f]/u.test(text)) throw new Error(binary);
    return { text: text.replace(/\r\n?/gu, '\n'), encoding };
  }
  throw new Error('无法识别文本编码，请将原文另存为 UTF-8 或 GB18030。');
}

function shorten(text, max) {
  if (text.length <= max) return text;
  return text.slice(0, /[\uDC00-\uDFFF]/u.test(text[max]) ? max - 1 : max);
}

const numbered = /^(?:正文\s*)?第\s*[0-9０-９〇零一二三四五六七八九十百千万萬亿億两兩廿卅壹贰貳叁參肆伍陆陸柒捌玖拾佰仟]+\s*[章回节節卷部篇集话話幕]/u;
const named = /^(?:前言|引言|引子|楔子|序言|序章|序幕|序|开篇|尾声|尾聲|终章|終章|终幕|大结局|大結局|结语|後記|后记|后序|跋|完本感言|番外篇?|[上中下]卷|卷[首末])(?:[0-9０-９一二三四五六七八九十]+)?(?:$|[\s·：:、—.．\-（(])/u;
function chapterHeading(line) {
  const candidate = line.replace(/^[【《「［\[]\s*|[】》」］\]]$/gu, '');
  if (named.test(candidate) || /^卷[0-9０-９零〇一二三四五六七八九十百]+(?:$|[\s·：:、—])/u.test(candidate)) return true;
  const match = numbered.exec(candidate);
  if (!match) return false;
  // Keep prose such as “第一回见她，雪还没停。” inside the chapter.
  const rest = candidate.slice(match[0].length);
  return !rest || /^[\s:：、·—.．\-【（(】\]]/u.test(rest) || !/[，。！？；,“”]/u.test(rest);
}

// Ignore nested Markdown subheads inside chapters and headers inside code
// fences. Traverse offsets instead of allocating one string per line of a book.
function* headings(text, markdown) {
  let fence = '';
  for (let at = 0; at < text.length;) {
    const end = text.indexOf('\n', at);
    let next = end < 0 ? text.length : end + 1;
    const line = text.slice(at, next).trim();
    if (line.startsWith('```') || line.startsWith('~~~')) {
      const mark = line.slice(0, 3);
      if (!fence) fence = mark;
      else if (fence === mark) fence = '';
    } else if (!fence && line && line.length <= 168) {
      const heading = /^(#{1,6})\s*(?!#)(.+)$/u.exec(line);
      const title = (heading ? heading[2].replace(/\s+#+$/u, '').trim() : line)
        .replace(/^(\*\*|__)(.+)\1$/u, '$2').trim();
      const explicit = chapterHeading(title);
      let level = heading && /\s/u.test(line[heading[1].length]) ? heading[1].length : 0;
      // Markdown also allows a short title followed by a line of = or -.
      if (markdown && !heading && (text[next] === '=' || text[next] === '-') && !/[。！？”]$/u.test(title)) {
        const stop = text.indexOf('\n', next);
        const after = stop < 0 ? text.length : stop + 1;
        const rule = text.slice(next, after).trim();
        if (/^(?:={3,}|-{3,})$/u.test(rule)) {
          level = rule[0] === '=' ? 1 : 2;
          next = after;
        }
      }
      if (title && (explicit || level)) yield { at, next, title, level, explicit };
    }
    at = next;
  }
}

// Search just the region around the desired length. Looking back over a full
// unpunctuated book once per split would be quadratic.
function boundary(body, at, target) {
  const from = at + Math.floor(target * 0.65);
  const window = body.slice(from, at + Math.floor(target * 1.2));
  for (const re of [/\n/gu, /[。！？!?…][”」』’]?/gu]) {
    let best = -1;
    for (const match of window.matchAll(re)) {
      const offset = from + match.index + match[0].length;
      if (best < 0 || Math.abs(offset - at - target) < Math.abs(best - at - target)) best = offset;
      if (offset >= at + target) break;
    }
    if (best > 0) return best;
  }
  const cut = at + target;
  return /[\uDC00-\uDFFF]/u.test(body[cut]) ? cut - 1 : cut;
}

export function bodyCharacters(text) {
  const compact = text.replace(/\s+/gu, '');
  return compact.length - (compact.match(/[\uDC00-\uDFFF]/g)?.length || 0);
}

function split(text, markdown) {
  const chapters = [];
  let characters = 0, detected = false;
  function append(raw, heading, auto = false) {
    const body = raw.trim();
    if (!body) return;
    // A named chapter is preserved up to 300k UTF-16 units. That fits the
    // manuscript service's 1 MiB UTF-8 budget even for all-Han text.
    const target = auto ? 5000 : 250000;
    const limit = Math.floor(target * 1.2);
    let part = 0;
    for (let start = 0; start < body.length;) {
      const stop = body.length - start <= limit ? body.length : boundary(body, start, target);
      const value = body.slice(start, stop).trim();
      start = stop;
      if (!value) continue;
      if (chapters.length >= 9999) throw new Error('有正文的章节必须少于 10000 章，请分册导入。');
      const suffix = !auto && body.length > limit ? '（' + (++part) + '）' : '';
      const title = auto ? '第' + (chapters.length + 1) + '章' : shorten(heading, 160 - suffix.length) + suffix;
      chapters.push({ title, body: value });
      characters += bodyCharacters(value);
    }
  }

  const levels = Array(7).fill(0);
  for (const h of headings(text, markdown)) if (h.level) levels[h.level]++;
  const repeated = levels.findIndex((count) => count > 1);
  let at = 0, current = '';
  for (const h of headings(text, markdown)) {
    if (repeated > 0 && h.level > repeated && !h.explicit) continue;
    append(text.slice(at, h.at), current || '前言');
    at = h.next;
    current = h.title;
    detected = true;
  }
  append(text.slice(at), current, !detected);
  if (!chapters.length) throw new Error('没有读到正文，请选择含有正文的文件。');
  return { chapters, characters, detected };
}

export async function readCinemaFile(file) {
  const name = file?.name?.split(/[\\/]/u).at(-1)?.trim() || '';
  const extension = /\.(?:txt|md|markdown)$/iu;
  if (!extension.test(name) || typeof file?.arrayBuffer !== 'function')
    throw new Error('请选择 TXT 或 Markdown（.md）原文文件。');
  if (file.size > maxFileSize) throw new Error(fileLimit);
  const title = shorten(name.replace(extension, '').trim() || '未命名作品', 160);
  const { text, encoding } = decode(new Uint8Array(await file.arrayBuffer()));
  return { title, encoding, ...split(text, !/\.txt$/iu.test(name)) };
}

// Keep verse line breaks intact. Expose natural paragraphs for short works
// without multiplying the number of requests for a long unheaded manuscript.
export function adaptationText(novel,form) {
  if (novel.detected || !['prose','poetry','memoir'].includes(form)) return novel;
  const poem = form==='poetry';
  const blocks = [];
  for (const {body} of novel.chapters) {
    const parts=body.split(poem ? /\n[^\S\n]*\n+/u : /\n+/u).map(p=>p.trim()).filter(Boolean);
    if (novel.characters<=24000 && parts.length<=72) blocks.push(...parts);
    else blocks.push(body);
  }
  const chapters=blocks.map((body,i)=>({title:'第'+(i+1)+(poem?'节':'段'),body}));
  return chapters.length && chapters.length<=9999 ? {...novel,chapters} : novel;
}
