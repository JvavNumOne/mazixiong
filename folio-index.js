import { volumeHeading } from './manuscript.js';
// Index settings and chapter memberships once, without reading manuscript text.
export const normalize = value => String(value || '').trim().normalize('NFKC').toLowerCase();
const collator = new Intl.Collator('zh-CN-u-co-pinyin', { numeric: true, sensitivity: 'base' });
const origin = { characters: 'bookPersonId', scenes: 'bookSceneId', locations: 'bookLocationId' };
const statuses = { active: '在场', absent: '退场', dead: '离世' };

export function indexRecords(book, group) {
  const source = group === 'hooks' ? book.hooks : group === 'chapters' ? book.chapters : book.bible[group];
  const byId = new Map(), byName = new Map();
  const rows = source.map((item, index) => {
    const title = (item.name ?? item.title ?? '').trim();
    const key = normalize(title);
    const row = { item, index, title, key, group, chapters: [], edges: [], status: statuses[item.status] ? item.status : 'unset' };
    byId.set(item.id, row);
    if (key) byName.set(key, byName.has(key) ? null : row);
    return row;
  });
  if (group === 'characters') {
    for (const link of book.bible.relations) {
      const from = byId.get(link.from), to = byId.get(link.to);
      if (!from || !to || from === to) continue;
      from.edges.push({ peer: to.item, link, incoming: false });
      to.edges.push({ peer: from.item, link, incoming: true });
    }
  }
  if (origin[group]) book.chapters.forEach((chapter, index) => {
    for (const item of chapter.map?.[group] || []) {
      const id = item[origin[group]];
      const row = id ? byId.get(id) : byName.get(normalize(item.name));
      if (row && row.chapters.at(-1)?.chapter !== chapter) row.chapters.push({ chapter, index });
    }
  });
  for (const row of rows) {
    const { item, index, chapters, edges } = row;
    const role = item.role || item.place || item.note;
    const volume = group === 'chapters' && volumeHeading(book, item);
    row.summary = group === 'chapters' ? [volume, '第 ' + (index + 1) + ' 章'].filter(Boolean).join(' · ') :
      role || item.detail || item.personality || item.state || item.origin?.quote || '';
    row.fields = normalize([volume, role, item.personality, item.detail, item.state, statuses[item.status],
      item.origin?.quote, item.payoff?.quote, group === 'chapters' && `第` + (index + 1) + '章',
      ...chapters.map(c => '第' + (c.index + 1) + '章 ' + c.chapter.title),
      ...edges.map(({ peer, link }) => [peer.name, link.label, link.detail].join(' ')),
    ].filter(Boolean).join(' '));
  }
  return rows;
}

export function findRecords(rows, { query = '', filter = '', order = '', active = '' } = {}) {
  const term = normalize(query);
  const parts = term.split(/\s+/u).filter(Boolean);
  const matches = rows.filter(row => {
    if (filter === 'current' && !row.chapters.some(c => c.chapter.id === active)) return false;
    if (filter === 'linked' && !row.edges.length) return false;
    if (filter === 'detached' && row.edges.length) return false;
    if (filter === 'star' && !row.item.starred) return false;
    if (filter && ['absent', 'active', 'dead', 'unset'].includes(filter) && row.status !== filter) return false;
    return parts.every(part => row.key.includes(part) || row.fields.includes(part));
  });
  const score = row => row.key === term ? 0 : row.key.startsWith(term) ? 1 : row.key.includes(term) ? 2 : 3;
  if (term || order) matches.sort((a, b) => {
    if (term && score(a) !== score(b)) return score(a) - score(b);
    if (order === 'name') return collator.compare(a.title, b.title);
    if (order === 'latest') return (b.chapters.at(-1)?.index ?? -1) - (a.chapters.at(-1)?.index ?? -1);
    if (order === 'relations') return b.edges.length - a.edges.length;
    if (order === 'new') return b.index - a.index;
    return 0;
  });
  return matches;
}
