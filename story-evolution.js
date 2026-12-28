import { bookMapLimits, currentScene, emptyStoryMap, mapLimits, prepareStoryMap } from './story-map-data.js';
import { newId, syncBookRelations } from './library-data.js';
import { readEvolution, readProposals } from './evolution-evidence.js';
import { readChapterOutline } from './story-continuity.js';
import { asOfChapter } from './story-context.js';

const origin = { characters: 'bookPersonId', locations: 'bookLocationId', scenes: 'bookSceneId' };
const normalized = name => String(name || '').trim().normalize('NFKC').toLowerCase().replace(/\s+/gu, '');

// A matching name is useful only when unambiguous. Never guess between namesakes.
function findNamed(entries, name) {
  const key = normalized(name);
  if (!key) return null;
  const matches = entries.filter(item => normalized(item.name) === key);
  return matches.length > 1 ? null : matches[0];
}

function localCopy(map, group, entry) {
  const source = origin[group];
  const linked = map[group].find(item => item[source] === entry.id);
  if (linked) return linked;
  let local = findNamed(map[group], entry.name);
  if (local === null || (local?.[source] && local[source] !== entry.id)) return null;
  if (!local) {
    if (map[group].length >= mapLimits[group]) return null;
    const { history, firstChapterId, ...fields } = entry;
    local = { ...fields, id: newId() };
    if (group === 'characters') local.bookStateOrigin = { status: entry.status || '', state: entry.state || '' };
    if (group === 'scenes') local.location = '';
    map[group].push(local);
  }
  local[source] = entry.id;
  return local;
}

function linkScene(bible, map, scene) {
  const existing = findNamed(map.scenes, scene.name);
  if (existing?.place && scene.place && normalized(existing.place) !== normalized(scene.place)) return null;
  const place = bible.locations.find(item => item.id === scene.location) || findNamed(bible.locations, scene.place);
  // A place may only be a text label. Reuse the scene without inventing
  // a location card or picking among equally named places.
  if (!scene.location && !place) return localCopy(map, 'scenes', scene);
  if (!place) return null;
  const location = localCopy(map, 'locations', place);
  if (!location) return null;
  const local = localCopy(map, 'scenes', scene);
  if (local && !local.location) local.location = location.id;
  return local;
}

// A continuation is identified by the preceding chapter's link, never by a
// model-supplied id or the mere fact that two scenes share a location.
function sceneChoices(book, chapter, bible, plan) {
  const names = [...(plan.scenes || [])];
  const selected = [];
  if (plan.action === 'next' && plan.continueScene === true) {
    const previous = book.chapters[book.chapters.findIndex(item => item.id === chapter.id) - 1]?.map;
    const prior = previous?.scenes && currentScene(previous);
    const source = prior?.bookSceneId && bible.scenes.find(item => item.id === prior.bookSceneId);
    const first = normalized(names[0]);
    if (prior && (!first || first === normalized(prior.name) || first === normalized(source?.name))) {
      // Do not fall back to a namesake when the old link is stale or when
      // the author has already staged the opening of the next chapter.
      names.shift();
      const place = normalized(previous.locations?.find(item => item.id === prior.location)?.name || prior.place || source?.place);
      const matchesPlace = !place || (!source?.place || normalized(source.place) === place) &&
        (!plan.locations?.length || plan.locations.some(name => normalized(name) === place));
      if (source && matchesPlace && !chapter.body.trim() && !chapter.map.scenes.length) selected.push(source);
    }
  }
  return [...selected, ...names.map(name => findNamed(bible.scenes, name)).filter(Boolean)];
}

// Proposals are only writing instructions. They never create a global node.
export function pendingProposals(book, chapter) {
  const pending = readProposals(chapter.autoOutline?.proposals);
  for (const group of Object.keys(origin)) {
    pending[group] = pending[group].filter(entry => findNamed(book.bible[group], entry.name) === undefined &&
      findNamed(chapter.map[group], entry.name) === undefined);
  }
  return pending;
}

export function canResumeOutline(chapter, checkpoint, instruction) {
  return Boolean(readChapterOutline(chapter.autoOutline) && !checkpoint?.stalePlan &&
    (!chapter.writingReview || checkpoint) && (!instruction || instruction === chapter.autoOutline.authorDirection));
}

function inheritState(local, source) {
  const origin = local.bookStateOrigin || {};
  for (const key of ['status', 'state']) {
    if ((local[key] || '') !== (origin[key] || '')) continue;
    if (source[key]) local[key] = source[key];
    else delete local[key];
    origin[key] = source[key] || '';
  }
  local.bookStateOrigin = origin;
}

export function stageChapter(book, chapter, plan, instruction, keepOutline = false) {
  const map = chapter.map ||= emptyStoryMap();
  prepareStoryMap(map);
  const current = asOfChapter(book, chapter);
  const bible = current.bible;
  // A blank chapter may have been prepared before intervening events. Refresh
  // inherited fields only. Author overrides and existing prose take priority.
  if (!chapter.body.trim()) {
    for (const local of map.characters) {
      if (!local.bookPersonId) continue;
      const source = bible.characters.find(person => person.id === local.bookPersonId);
      if (source) inheritState(local, source);
    }
  }
  if (keepOutline && readChapterOutline(chapter.autoOutline)) {
    syncBookRelations(current, map);
    return;
  }
  // Bring in known entries for a new chapter, an existing blank, or a partial
  // chapter. Keep the author's cards, active scene, custom edges and positions.
  for (const [group, names] of [['characters', plan.cast], ['locations', plan.locations]]) {
    for (const name of names || []) {
      const entry = findNamed(bible[group], name);
      if (!entry || entry.status === 'dead' || entry.status === 'absent') continue;
      localCopy(map, group, entry);
    }
  }
  for (const scene of sceneChoices(book, chapter, bible, plan)) {
    const local = linkScene(bible, map, scene);
    if (local && !map.activeScene) map.activeScene = local.id;
  }
  syncBookRelations(current, map);
  chapter.autoOutline = {
    ...readChapterOutline(plan), authorDirection: instruction || '', proposals: readProposals(plan.proposals),
  };
}

function remember(entry, chapterId, before) {
  const history = entry.history ||= [];
  if (history.at(-1)?.chapterId !== chapterId) history.push({ chapterId, before });
}

const stateText = person => [({ active: '在场', absent: '退场', dead: '离世' })[person.status], person.state].filter(Boolean).join(' · ');
const linkText = edge => [edge.label, edge.detail].filter(Boolean).join(' · ');

// Called only when the exact reviewed passage is being committed. The caller
// saves these changes and the chapter text in the same revision transaction.
export function applyEvolution(book, chapter, start, end, value) {
  if (!value || !Number.isInteger(start) || !Number.isInteger(end) ||
      start < 0 || end <= start || end !== chapter.body.length) return 0;
  const index = book.chapters.findIndex(item => item.id === chapter.id);
  if (index < 0 || book.chapters.slice(index + 1).some(item => item._hasText || item.body?.trim())) return 0;
  const segment = chapter.body.slice(start, end);
  const changes = readEvolution(value, segment);
  const bible = book.bible;
  const map = chapter.map;
  const chapterId = chapter.id;
  const events = [];
  const departed = new Set(bible.characters.filter(item => ['absent', 'dead'].includes(item.status)).map(item => item.id));
  const record = (type, entry, name, detail, quote, before = '') => {
    const offset = start + segment.indexOf(quote);
    events.push({ type, entityId: entry.id, name, detail, quote, start: offset, ...(before && { before }) });
  };
  function ensure(group, item, fields) {
    const local = findNamed(map[group], item.name);
    if (local === null) return;
    const id = local?.[origin[group]];
    let entry = id ? bible[group].find(candidate => candidate.id === id) : findNamed(bible[group], item.name);
    if (entry === null || (id && !entry) || (!entry && !local && map[group].length >= mapLimits[group])) return;
    if (!entry) {
      if (bible[group].length >= bookMapLimits[group]) return;
      entry = { id: newId(), name: local?.name || item.name, firstChapterId: chapterId };
      for (const field of fields) entry[field] = local?.[field] || item[field] || '';
      if (group === 'characters') {
        entry.status = local?.status || 'active';
        entry.state = local?.state || '';
      }
      bible[group].push(entry);
      const type = { characters: 'person', locations: 'place', scenes: 'scene' }[group];
      record(type, entry, entry.name, entry.role || entry.detail || entry.place || '首次登场', item.quote);
    }
    return entry;
  }

  for (const item of changes.characters) {
    const person = ensure('characters', item, ['role', 'personality']);
    if (person && person.status !== 'dead' && person.status !== 'absent') localCopy(map, 'characters', person);
  }
  for (const item of changes.locations) {
    const place = ensure('locations', item, ['detail']);
    if (place) localCopy(map, 'locations', place);
  }
  for (const item of changes.scenes) {
    const existing = findNamed(bible.scenes, item.name);
    const local = findNamed(map.scenes, item.name);
    if (existing === null || local === null || [existing, local].some(scene =>
      scene?.place && normalized(scene.place) !== normalized(item.place))) continue;
    const place = ensure('locations', { name: item.place, quote: item.quote }, ['detail']);
    if (!place || !localCopy(map, 'locations', place)) continue;
    const scene = ensure('scenes', item, ['place', 'detail']);
    if (!scene) continue;
    if (!scene.location) scene.location = place.id;
    const linked = linkScene(bible, map, scene);
    if (linked && (item.active || !map.activeScene)) map.activeScene = linked.id;
  }
  function personByName(name) {
    const local = findNamed(map.characters, name);
    if (local === null) return null;
    return local?.bookPersonId ? bible.characters.find(item => item.id === local.bookPersonId)
      : findNamed(bible.characters, name);
  }
  for (const change of changes.states) {
    const person = personByName(change.name);
    if (!person || person.status === 'dead') continue;
    const local = localCopy(map, 'characters', person);
    if (!local || local.status === 'dead') continue;
    const next = { status: change.status, state: change.state };
    if (person.status !== next.status || person.state !== next.state) {
      const before = { status: person.status || '', state: person.state || '' };
      remember(person, chapterId, before);
      record('state', person, person.name, stateText(next), change.quote, stateText(before));
      Object.assign(person, next);
    }
    inheritState(local, next);
  }
  for (const change of changes.relations) {
    const from = personByName(change.from), to = personByName(change.to);
    if (!from || !to || from.id === to.id) continue;
    if ([from, to].some(person => departed.has(person.id) && person.status !== 'active')) continue;
    const a = localCopy(map, 'characters', from), b = localCopy(map, 'characters', to);
    if (!a || !b) continue;
    const pair = edge => edge.from === from.id && edge.to === to.id;
    const related = bible.relations.filter(pair);
    if (related.length > 1) continue;
    const local = map.relations.find(edge => edge.from === a.id && edge.to === b.id);
    let edge = related[0];
    const old = edge && { label: edge.label || '', detail: edge.detail || '' };
    if (edge && old.label === change.label && old.detail === change.detail) continue;
    if (!edge) {
      if (bible.relations.length >= bookMapLimits.relations ||
          (!local && map.relations.length >= mapLimits.relations)) continue;
      edge = { id: newId(), from: from.id, to: to.id, firstChapterId: chapterId };
      bible.relations.push(edge);
    } else {
      remember(edge, chapterId, old);
    }
    Object.assign(edge, { label: change.label, detail: change.detail });
    record('relation', edge, from.name + ' → ' + to.name, linkText(edge), change.quote, old && linkText(old));
    // A locally overridden edge is an author instruction. Keep it separate.
    if (local && !local.bookOrigin && old && local.label === old.label && local.detail === old.detail) {
      local.bookOrigin = { id: edge.id, ...old };
    }
  }
  if (events.length || changes.characters.length || changes.relations.length) syncBookRelations(book, map);
  if (events.length) {
    chapter.evolution ||= [];
    chapter.evolution.push(...events.sort((a, b) => a.start - b.start));
  }
  return events.length;
}
