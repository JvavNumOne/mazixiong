import { readStoryNotes } from './story-continuity.js';

// The worker has four full preceding chapters. Keep local writing on the
// same bounded window and never treat a later chapter as evidence.
function recent(chapters, index) {
  if (!Array.isArray(chapters) || !Number.isInteger(index) || index < 0 || index >= chapters.length) return [];
  const rows = [];
  for (let i = Math.max(0, index - 4); i <= index; i++) {
    const chapter = chapters[i];
    if (typeof chapter?.body !== 'string') continue;
    const text = chapter.body.slice(-14000).trim();
    if (text) rows.push({ number: i + 1, text, chapter });
  }
  return rows;
}

function lastTurn({ chapter, text }) {
  const review = chapter.writingReview;
  if (!review || review.result?.issues?.length || review.length !== chapter.body.length) return '';
  const notes = review.result?.storyNotes;
  if (!Array.isArray(notes)) return '';
  const turn = readStoryNotes(notes.slice(-12), text).findLast(note => note.kind === 'turn');
  return turn?.detail.replace(/\s+/gu, ' ') || '';
}

const bodyParts = /[左右双两](?:手|脚|肩|腿|臂|膝|掌)|手(?:指|背|腕|掌|肘|心)|肩(?:头|膀)|指(?:头|尖|节)|掌(?:心|根)|胳膊|膝|肘|脚(?:尖|跟|掌|底|踝)|鞋(?:跟|尖|底)|后背|腰(?:间|身)|靴(?:底|跟|尖)/gu;
const motion = /[挪抬托贴松扶蹭撑绕抵提捏抓攥靠扣伸攀按落转滑弯侧夹蜷蹬拧架收举握抻蹲压拖挤紧撞勾缩搭抽躬翻绷掖踩塞]/u;

// A single fight, a motif or a named injury is not a problem. Count sentences
// that stage a physical movement, and use density only as an editing signal.
function movement(text) {
  const sentences = text.split(/[。！？!?\n]+/u).filter(line => line.trim().length > 5);
  const cues = new Map();
  const lines = [];
  for (const line of sentences) {
    if (!motion.test(line)) continue;
    const parts = line.match(bodyParts);
    if (!parts) continue;
    for (const part of parts) cues.set(part, (cues.get(part) || 0) + 1);
    lines.push(line.trim());
  }
  const ratio = lines.length / Math.max(1, sentences.length);
  return { dense: lines.length >= 6 && ratio >= 0.24, ratio, lines, cues };
}

const patterns = [
  ['救险', /救下|救出|救人|解救|获救|脱险|救回|救了|营救|舍身|代受|相救/u],
  ['伤病或自损', /伤势|受伤|伤重|重伤|受创|负伤|折损|自损|自毁|失去知觉|失血|昏迷|耗尽/u],
  ['查证或对质', /查账|对账|查验|核验|核查|查证|举证|对质|审问|盘问|逼问|质问|逼供/u],
  ['追逐或逃脱', /追击|追捕|追杀|逃脱|逃出|追赶|突围|脱身|逃离/u],
];

// Retrieval cue only. A promise, rumour or failed bid in a turn must never be
// promoted to a confirmed possession by this heuristic.
const gain = /赢得|赢回|夺回|夺得|收复|掌管|拿到|获准|保住|升任|结盟|学会|救回|谈成|攒下|建起|买下|付清|换来/u;

export function paceContext(chapters, index) {
  const rows = recent(chapters, index).slice(-4);
  if (!rows.length) return '';
  const lines = [];
  const turns = [];
  const dense = [];
  let gainChapter;
  for (const row of rows) {
    const turn = lastTurn(row);
    if (turn) {
      turns.push(turn);
      if (gain.test(turn) && !/[未没若拟谣将]/u.test(turn)) gainChapter = row.number;
      lines.push(`第${row.number}章 · ${turn.length > 64 ? turn.slice(0, 31) + '…' + turn.slice(-32) : turn}`);
    }
    const stats = movement(row.text);
    if (stats.dense) dense.push({ number: row.number, ...stats });
  }
  if (lines.length) lines.unshift('近期已写转折（供比较，勿重演）');
  const repeated = patterns.filter(([, re]) => turns.filter(turn => re.test(turn)).length >= 2);
  if (repeated.length) {
    lines.push(`多章转折都涉及${repeated.map(([name]) => name).join('、')}。检查谁在解难、用什么办法、谁获益。相同手续从简，若局面未变，可让旁人凭此前所得接手，给主角新的选择。`);
  }
  if (dense.length >= 2) {
    const totals = new Map();
    for (const row of dense) for (const [part, n] of row.cues) totals.set(part, n + (totals.get(part) || 0));
    const cues = [...totals].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([part, n]) => `${part}${n}次`);
    lines.push(`第${dense.map(r => r.number).join('、')}章肢体动作集中（${cues.join('、')}）。省去重复调度，保留决定成败的细节，把篇幅留给人物反应和选择之后的变化。`);
  }
  if (gainChapter) lines.push(`核对第${gainChapter}章的成果是否到手、至今是否有效。适时让当事人用它做成过去做不到的事，写出旁人态度的改变，别急着重置局面。`);
  else if (rows.length >= 2) lines.push('对照读者期待和前几次付出。时机合适时，让赢来的名声、本事、信任或资源真正派上用场，让人物享用成果。尊重低谷与留白，避免每次刚赢就靠新伤或新危机抵消。');
  return lines.join('\n');
}

// An optional prose polish, never an issue that can stop a writing run.
// Require both a dense candidate and a pattern already established in prose.
export function pacePolish(chapters, index, text) {
  if (typeof text !== 'string' || text.length < 220) return null;
  const stats = movement(text.slice(0, 14000));
  if (stats.lines.length < 8 || stats.ratio < 0.5) return null;
  const dense = recent(chapters, index).slice(-3).filter(row => movement(row.text).dense);
  if (dense.length < 2) return null;
  for (const line of stats.lines) {
    const quote = line.slice(0, 100);
    if (text.indexOf(quote) === text.lastIndexOf(quote)) {
      return { quote, instruction: '本节密集拆写肢体动作，前面多章也有类似写法。压缩反复换手挪步的过程，保留改变胜负或人物关系的关键动作，把省下的篇幅留给结果与反应，不补字数。' };
    }
  }
  return null;
}

// Only substantial, verbatim reuse can block a draft. Check overlapping
// windows, counting each candidate character at most once, even when several
// older chapters contain the same passage. Preserve raw offsets for repair.
export function paceIssue(chapters, index, text) {
  if (typeof text !== 'string' || text.length < 144) return null;
  const draft = text.slice(0, 14000);
  const letters = [...draft.matchAll(/[\p{L}\p{N}]/gu)];
  if (letters.length < 144) return null;
  const prior = recent(chapters, index).reverse().map(row => ({
    number: row.number, plain: row.text.replace(/[^\p{L}\p{N}]/gu, ''),
  }));
  const characters = letters.map(hit => hit[0]);
  const plain = characters.join('');
  const width = 48;
  let covered = 0, end = 0, run = 0, longest = 0, position = 0;
  const seen = new Set();
  let bestStart, source;
  for (let start = 0; start + width <= letters.length; start += 8) {
    const block = characters.slice(start, start + width).join('');
    const chapter = prior.find(row => row.plain.includes(block));
    // String positions use UTF-16 offsets. A CJK extension character may
    // consume two code units but still counts as one letter in the window.
    const repeats = !chapter && plain.indexOf(block) + block.length <= position;
    position += characters.slice(start, start + 8).join('').length;
    if (!chapter && !repeats) continue;
    const added = start + width - Math.max(start, end);
    run = start <= end ? run + added : added;
    covered += added;
    end = start + width;
    if (run > longest) {
      longest = run;
      bestStart = start;
      source = chapter ? `第${chapter.number}章` : '本节前部';
    }
    for (const letter of block) seen.add(letter);
  }
  // One long run or a patchwork covering at least half the new draft.
  // Point the repair at the longest run, not an earlier deliberate echo.
  if (seen.size < 28 || (longest < 160 && (covered < 144 || covered < letters.length / 2))) return null;
  const last = letters[bestStart + width - 1];
  const evidence = draft.slice(letters[bestStart].index, last.index + last[0].length).slice(0, 120);
  return {
    problem: `本节有大段文字与已写内容重合，去除标点和空白后累计至少 ${covered} 字。下列片段见于${source}。`,
    evidence,
    suggestion: '删掉照搬的段落，从上次结果之后推进。若有意呼应，保留必要短句，写清这次不同的决定和后果。',
  };
}
