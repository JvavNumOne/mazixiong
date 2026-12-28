import { emptyStoryMap, graphKey, mapLimits, prepareStoryMap } from './story-map-data.js';
import { defaultVolumeId } from './volume-data.js';

export const libraryKey = 'leafdraft-library-v2';
export const bookGroups = {
  characters: { label: '人物', icon: 'people', settings: [['role', '身份与目标'], ['personality', '性格与行为']] },
  locations: { label: '地点', icon: 'pin', settings: [['detail', '地点设定']] },
  scenes: { label: '场景', icon: 'book', settings: [['place', '所在地点'], ['detail', '场景内容']] },
  beats: { label: '剧情脉络', icon: 'timeline', settings: [['detail', '情节走向']] },
};

const trim = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
export const newId = () => crypto.randomUUID();
export const named = entries => entries.filter(item => item.name.trim());
const emptyBible = () => ({ characters: [], locations: [], scenes: [], beats: [], relations: [], positions: {} });

export function cleanBlueprint(value) {
  const data = value || {};
  const bible = emptyBible();
  for (const [group, definition] of Object.entries(bookGroups)) {
    if (!Array.isArray(data[group])) continue;
    bible[group] = data[group].slice(0, mapLimits[group]).map(entry => {
      const item = { name: trim(entry?.name, mapLimits.name) };
      for (const [field] of definition.settings) item[field] = trim(entry?.[field], field === 'place' || field === 'role' ? mapLimits.short : mapLimits.detail);
      return item;
    }).filter(entry => entry.name);
  }
  const names = new Set(bible.characters.map(person => person.name));
  const relations = (Array.isArray(data.relations) ? data.relations : []).slice(0, mapLimits.relations).map(relation => ({
    from: trim(relation?.from, mapLimits.name), to: trim(relation?.to, mapLimits.name),
    label: trim(relation?.label, mapLimits.short), detail: trim(relation?.detail, mapLimits.detail),
  })).filter(relation => relation.label && relation.from !== relation.to && names.has(relation.from) && names.has(relation.to));
  return { title: trim(data.title, 60), genre: trim(data.genre, 32), premise: trim(data.premise, 1100), world: trim(data.world, mapLimits.world), ...bible, relations };
}

export function makeBook(input) {
  const { title, genre, premise, world, ...entries } = cleanBlueprint(input);
  const bible = emptyBible();
  for (const group of Object.keys(bookGroups)) bible[group] = entries[group].map(item => ({ ...item, id: newId() }));
  const ids = new Map(bible.characters.map(person => [person.name, person.id]));
  bible.relations = entries.relations.map(link => ({ ...link, id: newId(), from: ids.get(link.from), to: ids.get(link.to) }));
  return { id: newId(), title, genre, premise, world, bible, hooks: [], active: '', chapters: [], useKnowledge: true, speed: 'slow' };
}

function adoptBook(source, sample) {
  const book = structuredClone(source);
  book.hooks ??= [];
  book.id ||= newId();
  book.useKnowledge ??= true;
  book.genre ??= book.title === sample.title ? '悬疑' : '';
  book.premise ??= book.title === sample.title ? '七年前随船失踪的哥哥寄来一封信。雾港的邮局职员林照顺着这封信，追查那场被改写的海难。' : '';
  const first = sample.chapters[0];
  const usesSample = book.title === sample.title && book.chapters.some(chapter => chapter.id === first.id && chapter.body?.startsWith(first.body));
  book.world ??= usesSample ? sample.world : '';
  for (const chapter of book.chapters) {
    chapter.map ??= usesSample && chapter.id === first.id ? structuredClone(first.map) : emptyStoryMap();
    prepareStoryMap(chapter.map);
  }
  if (!book.bible) {
    book.bible = emptyBible();
    for (const group of Object.keys(bookGroups)) {
      const unique = new Map();
      for (const chapter of book.chapters) for (const entry of named(chapter.map[group] || [])) {
        const name = entry.name.trim();
        if (!unique.has(name)) unique.set(name, { ...entry, id: newId() });
      }
      book.bible[group] = [...unique.values()];
    }
  }
  return book;
}

export function loadLibrary(storage, sample) {
  const load = key => { try { return JSON.parse(storage.getItem(key)); } catch { return null; } };
  const saved = load(libraryKey);
  if (Array.isArray(saved?.books) && saved.books.length) {
    saved.sourceBook ??= saved.books.at(-1).id;
    for (const book of saved.books) {
      book.hooks ??= [];
      book.useKnowledge ??= true;
      book.bible.relations ??= [];
      book.bible.positions ??= {};
      book.chapters.forEach(chapter => prepareStoryMap(chapter.map));
    }
    return saved;
  }
  const legacy = load('leafdraft-story-v1');
  const book = adoptBook(legacy?.chapters?.length ? legacy : sample, sample);
  return { active: book.id, sourceBook: book.id, books: [book] };
}

export function makeChapter(title, book, picked) {
  const map = emptyStoryMap();
  const clone = ({ history, firstChapterId, ...entry }) => ({ ...entry, id: newId() });
  map.characters = named(book.bible.characters).filter(item => picked.has(graphKey('person', item.id))).map(item => ({
    ...clone(item), bookPersonId: item.id, bookStateOrigin: { status: item.status || '', state: item.state || '' },
  }));
  map.scenes = named(book.bible.scenes).filter(item => picked.has(graphKey('scene', item.id)))
    .map(item => ({ ...clone(item), bookSceneId: item.id }));
  const scenePlaces = new Set(map.scenes.map(item => item.place.trim()).filter(Boolean));
  map.locations = named(book.bible.locations).filter(item => picked.has(graphKey('place', item.id)) || scenePlaces.has(item.name.trim()))
    .map(item => ({ ...clone(item), bookLocationId: item.id }));
  // Imported scene locations are resolved by name against this chapter's own nodes.
  for (const scene of map.scenes) scene.location = '';
  prepareStoryMap(map);
  map.activeScene = map.scenes[0]?.id || '';
  syncBookRelations(book, map);
  const volumeId = defaultVolumeId(book);
  return { id: newId(), title, ...(volumeId && { volumeId }), body: '', prompt: '', plots: [], map };
}

const nameKey = name => name.trim().normalize('NFKC').toLowerCase();

export function syncBookRelations(book, map) {
  const roster = new Map(named(book.bible.characters).map(person => [person.id, person]));
  const matches = new Map();
  for (const person of named(map.characters)) {
    if (roster.has(person.bookPersonId) && !matches.has(person.bookPersonId)) matches.set(person.bookPersonId, person.id);
  }
  const names = new Map();
  for (const person of roster.values()) {
    const key = nameKey(person.name);
    names.set(key, names.has(key) ? null : person.id);
  }
  for (const person of named(map.characters)) {
    if (person.bookPersonId) continue;
    const id = names.get(nameKey(person.name));
    if (id && !matches.has(id)) matches.set(id, person.id);
  }

  const result = { added: 0, updated: 0, limited: 0 };
  for (const relation of book.bible.relations) {
    const from = matches.get(relation.from);
    const to = matches.get(relation.to);
    if (!from || !to || from === to) continue;
    const label = relation.label || '';
    const detail = relation.detail || '';
    const origin = { id: relation.id, label, detail };
    const local = map.relations.find(link => link.bookOrigin?.id === relation.id && link.from === from && link.to === to);
    if (local) {
      if (local.label === local.bookOrigin.label && local.detail === local.bookOrigin.detail && (local.label !== label || local.detail !== detail)) {
        Object.assign(local, { label, detail, bookOrigin: origin });
        result.updated++;
      }
      continue;
    }
    const duplicate = map.relations.some(link => graphKey(link.fromKind, link.from) === graphKey('person', from) &&
      graphKey(link.toKind, link.to) === graphKey('person', to) && link.label.trim() === label.trim());
    if (duplicate) continue;
    if (map.relations.length >= mapLimits.relations) { result.limited++; continue; }
    map.relations.push({ id: newId(), from, to, fromKind: 'person', toKind: 'person', label, detail, bookOrigin: origin });
    result.added++;
  }
  return result;
}

const object = fields => ({ type: 'object', properties: fields, required: Object.keys(fields), additionalProperties: false });
const string = { type: 'string' };
export const blueprintSchema = object({
  title: string, genre: string, premise: string, world: string,
  ...Object.fromEntries(Object.entries(bookGroups).map(([group, { settings }]) => [group, {
    type: 'array', items: object({ name: string, ...Object.fromEntries(settings.map(([key]) => [key, string])) }),
  }])),
  relations: { type: 'array', items: object({ from: string, to: string, label: string, detail: string }) },
});
