// Ranges hold half-open indexes into the actual reading order. No cloned
// manuscript, no synthetic chapter IDs and no assumptions about saved volumes.
function span(first, last, unit) {
  return '第' + first + (last > first ? '–' + last : '') + unit;
}

function stepFor(count) {
  const scale = 10 ** Math.floor(Math.log10(count / 5));
  for (const value of [1, 2, 5, 10]) {
    const step = Math.max(1, Math.round(value * scale));
    if (step * 5 >= count) return step;
  }
}

export function atlasHierarchy(path, custom = false) {
  // A hand-picked line can run backwards in time, so divide it by the
  // author's order. In the main story keep adjacent scenes of a chapter together.
  function range(lo, hi, kind, label) {
    const item = { lo, hi, kind, label, children: [] };
    if (hi - lo <= 8) return item;
    const chapters = kind === 'chapter' && path[lo].chapterNumber !== path[hi-1].chapterNumber;
    const starts = [];
    for (let i = lo; i < hi; i++) {
      if (!chapters || i === lo || path[i].chapterNumber !== path[i-1].chapterNumber) starts.push(i);
    }
    const step = starts.length <= 6 ? 1 : stepFor(starts.length);
    for (let i = 0; i < starts.length; i += step) {
      const a = starts[i], b = starts[i + step] ?? hi;
      const tag = chapters ? span(path[a].chapterNumber, path[b-1].chapterNumber, '章') : span(a+1, b, '幕');
      item.children.push(range(a, b, kind, tag));
    }
    return item;
  }
  const n = path.length;
  if (custom) return range(0, n, 'line', '整条线');
  const plan = path.findIndex(s => s.source === 'plan');
  if (plan <= 0 || n <= 8) return range(0, n, plan === 0 ? 'plan' : 'chapter', '全书');
  const main = range(0, plan, 'chapter', span(1, path[plan-1].chapterNumber, '章'));
  const future = range(plan, n, 'plan', '全书规划');
  const children = main.children.length && main.children.length < 6 ? main.children : [main];
  return { lo: 0, hi: n, kind: 'book', label: '全书', children: [...children, future] };
}

export function rangeTrail(root, index, depth = Infinity) {
  const trail = [root];
  while (trail.length <= depth) {
    const next = trail.at(-1).children.find(c => index >= c.lo && index < c.hi);
    if (!next) break;
    trail.push(next);
  }
  return trail;
}

function add(map, key) {
  if (key) map.set(key, (map.get(key) || 0) + 1);
}
const top = map => [...map].sort((a, b) => b[1] - a[1]).map(([key]) => key);

// Labels use actual setting records. A chapter-only cast member must never
// count as a confirmed appearance at every location in that chapter.
export function summarizeRange(range, path, lines, personId) {
  const locations = new Map(), cast = new Map(), threads = new Map(), events = new Map();
  const members = new Set();
  let hits = 0, chapterHits = 0;
  for (let i = range.lo; i < range.hi; i++) {
    const s = path[i];
    add(locations, s.place);
    for (const id of s.people) add(cast, id);
    for (const id of s.beats) add(events, id);
    for (const line of lines.get(s) || []) add(threads, line);
    if (personId && s.people.includes(personId)) hits++;
    if (personId && s.chapterPeople.includes(personId)) chapterHits++;
    s.chapterPeople.forEach(id => members.add(id));
  }
  const people = top(cast);
  return {
    places: top(locations), people, chapterPeople: [...members].filter(id => !cast.has(id)),
    lines: top(threads), beats: top(events), hits, chapterHits,
  };
}
