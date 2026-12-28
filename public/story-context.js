import { graphEntries, graphKey, mapLimits, writingMapFor } from './story-map-data.js';
import { volumeFor } from './volume-data.js';

const list = value => Array.isArray(value) ? value : [];
const short = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const key = value => short(value, 6000).normalize('NFKC').toLowerCase();
const chapterIndex = (chapters, chapter) => chapters.findIndex(item => item === chapter || item.id && item.id === chapter?.id);

// The global card represents the latest chapter. When writing earlier, undo
// later changes without mutating that card or copying its history to a chapter.
export function asOfChapter(book, chapter) {
  const chapters = list(book.chapters);
  const index = chapterIndex(chapters, chapter);
  const order = new Map(chapters.map((item, i) => [item.id, i]));
  const later = id => id && index >= 0 && (order.get(id) ?? Infinity) > index;
  const bible = { ...book.bible };
  for (const group of ['characters', 'locations', 'scenes', 'relations', 'beats']) {
    bible[group] = list(bible[group]).filter(item => !later(item.firstChapterId)).map(item => {
      if (!item.history) return item;
      const { history, ...copy } = item;
      const before = list(history).find(entry => later(entry.chapterId))?.before;
      if (before && group === 'characters') Object.assign(copy, { status: before.status, state: before.state || '' });
      if (before && group === 'relations') Object.assign(copy, { label: before.label || '', detail: before.detail || '' });
      return copy;
    });
  }
  const visible = new Set(graphEntries(bible).map(node => graphKey(node.kind, node.item.id)));
  bible.relations = bible.relations.filter(edge =>
    visible.has(graphKey(edge.fromKind, edge.from)) && visible.has(graphKey(edge.toKind, edge.to)));
  return { ...book, bible };
}

function top(entries, count, score) {
  if (entries.length <= count) return entries;
  // Preserve the author's order, particularly for the sequence of plot beats.
  const keep = new Set(entries.map(item => ({ item, score: score(item) }))
    .sort((a, b) => b.score - a.score).slice(0, count).map(row => row.item));
  return entries.filter(item => keep.has(item));
}

// Imported cards can predate editor length limits. Clip only the selected
// global context, never the stored cards or the author's chapter settings.
function boundedMap(map) {
  const limits = {
    ...mapLimits, state: mapLimits.detail, personality: mapLimits.detail, place: mapLimits.short, role: mapLimits.short,
    label: mapLimits.short, scene: mapLimits.name, from: mapLimits.name, to: mapLimits.name,
    fromGroup: mapLimits.groupName, toGroup: mapLimits.groupName,
  };
  const cards = [map, map.activeScene, ...map.characters, ...map.locations, ...map.scenes, ...map.relations,
    ...map.beats, ...map.customGroups, ...map.customGroups.flatMap(group => group.nodes)];
  for (const card of cards) {
    if (!card) continue;
    for (const field of Object.keys(card)) {
      if (typeof card[field] === 'string' && limits[field]) card[field] = short(card[field], limits[field]);
    }
  }
  return map;
}

// Only the global map is ranked. The complete chapter map is sent separately.
export function bookContextFor(book, chapter, query = '') {
  const { bible } = asOfChapter(book, chapter);
  const map = chapter?.map || {};
  const local = new Set(graphEntries(map).map(node => key(node.item.name)));
  const selected = new Set(list(map.characters).map(person => person.bookPersonId).filter(Boolean));
  const outline = chapter?.autoOutline;
  const volume = volumeFor(book, chapter);
  const focus = key([short(query, 2500), chapter?.title, outline?.goal, ...list(outline?.beats),
    outline?.turn, outline?.ending, volume?.goal, ...list(map.beats).map(beat => beat.name)].join('\n'));
  const chapters = list(book.chapters);
  const index = chapterIndex(chapters, chapter);
  const recent = index < 0 ? [] : chapters.slice(Math.max(0, index - 3), index);
  const passage = key(chapter?.body?.slice(-1600));
  const previous = key(recent.map(item => [item.body?.slice(-650), item.writingReview?.result?.summary].join('\n')).join('\n'));
  const recentIds = new Set([...recent, chapter].map(item => item?.id).filter(Boolean));
  // Short phrases retrieve e.g. a long-absent ferryman by occupation or location.
  const terms = [...new Set(Array.from(focus.matchAll(/(?=([\p{Script=Han}]{2}))/gu), hit => hit[1]))].slice(0, 96);
  function relevance(item) {
    const name = key(item.name);
    const text = key([item.role, item.state, item.detail, item.place, item.label].join('\n'));
    let score = Math.min(120, terms.reduce((n, word) => n + Number(text.includes(word)), 0) * 30);
    if (name && focus.includes(name)) score += 1000;
    if (name && local.has(name)) score += 650;
    if (name && passage.includes(name)) score += 450;
    if (name && previous.includes(name)) score += 65;
    if (recentIds.has(item.firstChapterId)) score += 40;
    return score;
  }
  const scores = new Map(bible.characters.map(person => {
    const core = /主角|男主|女主|主人公|视角人物|核心人物/u.test(person.role);
    const unavailable = ['dead', 'absent'].includes(person.status);
    const score = relevance(person) + (selected.has(person.id) ? 700 : 0) + (core ? 200 : 0) - (unavailable ? 100 : 0);
    return [person.id, score];
  }));
  const contacts = new Map();
  const edgeScores = new Map();
  for (const edge of bible.relations) {
    const from = scores.get(edge.from) || 0;
    const to = scores.get(edge.to) || 0;
    const weight = relevance(edge);
    edgeScores.set(edge, from + to + weight);
    // One hop only. A central character must not pull in an entire network.
    contacts.set(edge.from, Math.max(contacts.get(edge.from) || 0, weight + (to >= 350 ? 140 : 0)));
    contacts.set(edge.to, Math.max(contacts.get(edge.to) || 0, weight + (from >= 350 ? 140 : 0)));
  }
  const characters = top(bible.characters, 16, person => scores.get(person.id) + (contacts.get(person.id) || 0));
  const locationNames = new Map(bible.locations.map(place => [place.id, key(place.name)]));
  const scenePlace = scene => locationNames.get(scene.location) || key(scene.place);
  const scenes = top(bible.scenes, 8, scene => {
    const place = scenePlace(scene);
    return relevance(scene) + (scene.id === bible.activeScene ? 700 : 0)
      + (place && (focus.includes(place) || local.has(place)) ? 280 : 0);
  });
  const places = new Set(scenes.map(scenePlace).filter(Boolean));
  const locations = top(bible.locations, 8, place => relevance(place) + (places.has(key(place.name)) ? 180 : 0));
  const customGroups = list(bible.customGroups).slice(0, 4).map(group => ({
    ...group, nodes: top(list(group.nodes), 4, relevance),
  }));
  const compact = { ...bible, characters, scenes, locations, customGroups, beats: top(bible.beats, 12, relevance) };
  const visible = new Set(graphEntries(compact).map(node => graphKey(node.kind, node.item.id)));
  const edges = bible.relations.filter(edge => visible.has(graphKey(edge.fromKind, edge.from)) && visible.has(graphKey(edge.toKind, edge.to)));
  compact.relations = top(edges, 16, edge => edgeScores.get(edge));
  return boundedMap(writingMapFor(book, { map: compact }));
}

// The planner gets a short diagnostic, not a requirement to rotate the cast.
export function recentStageFor(book, chapter) {
  const chapters = list(book.chapters);
  const index = chapterIndex(chapters, chapter);
  const end = index < 0 ? chapters.length : index + 1;
  const rows = [];
  let visible;
  for (let i = Math.max(0, end - 5); i < end; i++) {
    const item = chapters[i];
    const excerpt = key([item.body?.slice(-1600), item.writingReview?.result?.summary].join('\n'));
    if (!excerpt) continue;
    const map = item.map || {};
    const names = group => {
      const entries = list(map[group]);
      if (entries.length) return entries.map(entry => short(entry.name, 16)).filter(Boolean);
      // Older manuscripts may have an empty map even for a finished chapter.
      visible ||= asOfChapter(book, chapter).bible;
      return visible[group].filter(entry => key(entry.name).length >= 2 && excerpt.includes(key(entry.name)))
        .map(entry => short(entry.name, 16));
    };
    const people = [...new Set(names('characters'))];
    const places = [...new Set([...names('locations'), ...list(map.scenes).map(scene => short(scene.place, 16)).filter(Boolean)])];
    if (people.length || places.length) rows.push({ number: i + 1, people, places });
  }
  if (!rows.length) return '';
  const recent = rows.slice(-4);
  const lines = recent.map(row => [`第${row.number}章`, row.people.slice(0, 5).join('、'), row.places.slice(0, 3).join('、')].filter(Boolean).join(' · '));
  const last = recent.slice(-3);
  if (last.length === 3 && last[2].number - last[0].number === 2) {
    for (const [field, label] of [['people', '人物'], ['places', '地点']]) {
      const common = last[0][field].filter(name => last.every(row => row[field].includes(name)));
      if (common.length) lines.push(`连续三章都有的${label}　${common.slice(0, 4).join('、')}`);
    }
  }
  return ['近章设定或原文提到的人物和地点，实际出场以正文为准', ...lines,
    '若新冲突需要不同身份、资源或地点，可让合适的旧人回归，也可引入新人或新地区。勿为了换人而换人。'].join('\n');
}
