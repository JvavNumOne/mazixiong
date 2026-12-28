// This is a projection of the settings, never a source of new book facts.
const rows = items => Array.isArray(items) ? items.filter(item => item?.id && item.name?.trim()) : [];
const norm = value => (value || '').normalize('NFKC').trim().toLowerCase();
const text = item => [item.name, item.detail].filter(Boolean).join('\n');
const unique = list => [...new Set(list)];

function catalogue(items) {
  const all = rows(items);
  const byId = new Map(), byName = new Map();
  for (const item of all) {
    byId.set(item.id, item);
    const key = norm(item.name);
    byName.set(key, byName.has(key) ? null : item);
  }
  return { all, byId, byName };
}

// Longest named entity first. A duplicate name blocks shorter matches too.
// Building the global trie once avoids checking every character against every scene.
function names(items, indexed) {
  const root = new Map();
  for (const item of items) {
    if (indexed?.get(item.id)?.name === item.name) continue;
    let node = root;
    for (const letter of norm(item.name)) {
      if (!node.has(letter)) node.set(letter, new Map());
      node = node.get(letter);
    }
    node.id = node.id === undefined || node.id === item.id ? item.id : null;
  }
  return root;
}

function mentions(value, dictionary, aliases) {
  const words = Array.from(norm(value));
  const result = new Set();
  for (let i = 0; i < words.length; i++) {
    let a = dictionary, b = aliases, id, end;
    for (let j = i; j < words.length && (a || b); j++) {
      a = a?.get(words[j]);
      b = b?.get(words[j]);
      if (a?.id === undefined && b?.id === undefined) continue;
      end = j;
      id = a?.id !== undefined && b?.id !== undefined && a.id !== b.id ? null
        : a?.id !== undefined ? a.id : b.id;
    }
    if (end === undefined) continue;
    const word = c => c && /[a-z0-9_]/i.test(c);
    // A lone surname in prose is not a reliable reference.
    if (id && end > i && !(word(words[i - 1]) && word(words[i])) &&
        !(word(words[end]) && word(words[end + 1]))) result.add(id);
    i = end;
  }
  return [...result];
}

function globalRecord(item, source, origin) {
  if (item[origin]) return source.byId.get(item[origin]);
  if (source.byId.has(item.id)) return source.byId.get(item.id);
  const same = source.byName.get(norm(item.name));
  if (same && origin === 'bookSceneId' && item.place && same.place && norm(item.place) !== norm(same.place)) return;
  return same;
}

function localRecords(items, source, origin, chapterId) {
  const local = new Map();
  for (const item of rows(items)) {
    let record = globalRecord(item, source, origin);
    if (!record) {
      record = { ...item, local: true, chapterId, localId: item.id, id: origin + ':' + chapterId + ':' + item.id };
      source.all.push(record);
    }
    local.set(item.id, { ...item, id: record.id });
  }
  return local;
}

function sceneEdges(map, people, places) {
  const links = new Map();
  for (const edge of map.relations || []) {
    const reverse = edge.toKind === 'scene';
    if (!reverse && edge.fromKind !== 'scene') continue;
    const scene = reverse ? edge.to : edge.from;
    const id = reverse ? edge.from : edge.to;
    const kind = (reverse ? edge.fromKind : edge.toKind) || 'person';
    if (!links.has(scene)) links.set(scene, { people: new Set(), places: new Set() });
    const group = links.get(scene);
    if (kind === 'person' && people.has(id)) group.people.add(people.get(id).id);
    if (kind === 'place' && places.has(id)) group.places.add(places.get(id));
  }
  return links;
}

// The order is the order of the author's scenes, except where ordered beats
// explicitly sequence them. Never zip beats and scenes together by array index.
function attachBeats(stops, entries) {
  // An explicit scene id needs no text matching. Build each index at most
  // once, and skip all of them for a plan with no beats.
  let byScene, byId, sceneNames, placeNames;
  const ordered = new Set(), unbound = [];
  for (const beat of entries) {
    let stop;
    if (beat.scene) {
      byScene ??= new Map(stops.map(item => [item.localSceneId || item.sceneId, item]));
      stop = byScene.get(beat.scene);
    } else if (stops.length) {
      const description = text(beat);
      sceneNames ??= names(stops);
      let found = mentions(description, sceneNames);
      if (!found.length) {
        // Keep ambiguous long names in the trie to block a shorter place
        // prefix from stealing the beat (e.g. 东港 versus two visits to 东港口).
        placeNames ??= names(stops.filter(item => item.place).map(item => ({ name: item.place, id: item.id })));
        found = mentions(description, placeNames);
      }
      if (found.length === 1) {
        byId ??= new Map(stops.map(item => [item.id, item]));
        stop = byId.get(found[0]);
      }
    }
    if (stop) {
      stop.beats.push(beat.id);
      if (beat.scene) ordered.add(stop);
    } else unbound.push(beat.id);
  }
  if (ordered.size > 1) {
    const sequence = ordered.values();
    for (const [i, stop] of stops.entries()) if (ordered.has(stop)) stops[i] = sequence.next().value;
  }
  return unbound;
}

export function buildAtlas(book) {
  const bible = book.bible || {};
  const people = catalogue(bible.characters), places = catalogue(bible.locations);
  const scenes = catalogue(bible.scenes), beats = catalogue(bible.beats);
  const peopleNames = names(people.all);
  const used = new Set(), stops = [];
  const implied = new Map();

  function placeFor(scene, locations, byName, edge) {
    const location = locations.get(scene.location) || places.byId.get(scene.location);
    if (location) return location;
    const key = norm(scene.place);
    if (!key) return edge?.places.size === 1 ? edge.places.values().next().value : undefined;
    if (byName.has(key)) return byName.get(key);
    if (places.byName.has(key)) return places.byName.get(key);
    if (!implied.has(key)) {
      const place = { id: 'implied:' + key, name: scene.place.trim(), local: true, derived: true, chapterId: '' };
      implied.set(key, place);
      places.all.push(place);
    }
    return implied.get(key);
  }

  function point(kind, record, place, scene, chapter, number = 0) {
    const prefix = chapter ? 'chapter:' + chapter.id : '';
    const id = kind === 'chapter' ? prefix : (prefix && prefix + ':') + kind + ':' + record.id;
    return { id, kind, name: record.name, detail: record.detail || '', source: chapter ? 'chapter' : 'plan',
      chapterId: chapter?.id || '', chapterTitle: chapter?.title || '', chapterNumber: number,
      placeId: place?.id || '', place: place?.name || record.place || '',
      sceneId: scene?.id || '', localSceneId: chapter && kind === 'scene' ? record.id : '',
      people: [], chapterPeople: [], personSources: {}, beats: [], chapterBeats: [] };
  }

  function relate(stop, edge, aliases, evidence, attached, cast = []) {
    const links = new Map();
    const add = (ids, label) => { for (const id of ids) if (!links.has(id)) links.set(id, label); };
    if (edge) add(edge.people, '关系连线');
    // A global scene may be imported before its graph. Carry only direct
    // links to members of this chapter, never a later chapter's whole cast.
    if (stop.chapterId && edges.has(stop.sceneId)) {
      const connected = edges.get(stop.sceneId).people;
      add(cast.filter(id => connected.has(id)), '关系连线');
    }
    for (const quote of evidence || []) add(mentions(quote, peopleNames, aliases), '演变记录');
    if (stop.kind === 'scene') add(mentions(text(stop), peopleNames, aliases), '场景提及');
    for (const id of stop.beats) {
      const beat = attached.get(id) || beats.byId.get(id);
      if (beat) add(mentions(text(beat), peopleNames, aliases), '情节提及');
    }
    stop.people = [...links.keys()];
    stop.personSources = Object.fromEntries(links);
    stop.chapterPeople = cast.filter(id => !links.has(id));
  }

  const edges = sceneEdges(bible, people.byId, places.byId);
  const planned = scenes.all.map(scene => point('scene', scene,
    placeFor(scene, places.byId, places.byName, edges.get(scene.id)), scene));
  const freeBeats = attachBeats(planned, beats.all);
  const byScene = new Map(planned.map(stop => [stop.sceneId, stop]));

  for (const [index, chapter] of (book.chapters || []).entries()) {
    const map = chapter.map || {};
    const cast = localRecords(map.characters, people, 'bookPersonId', chapter.id);
    const locations = localRecords(map.locations, places, 'bookLocationId', chapter.id);
    const events = localRecords(map.beats, beats, 'bookBeatId', chapter.id);
    const chapterBeats = new Map([...events.values()].map(beat => [beat.id, beat]));
    const locationNames = catalogue([...locations.values()]).byName;
    const aliases = names(cast.values(), people.byId);
    const peopleIds = unique([...cast.values()].map(item => item.id));
    const links = sceneEdges(map, cast, locations);
    const evidence = new Map();
    for (const event of chapter.evolution || []) {
      if (event.type !== 'scene' || !event.quote || !Number.isSafeInteger(event.start) || event.start < 0 ||
          !chapter.body?.startsWith(event.quote, event.start)) continue;
      if (!evidence.has(event.entityId)) evidence.set(event.entityId, []);
      evidence.get(event.entityId).push(event.quote);
    }
    const scenesHere = rows(map.scenes).map(entry => {
      const global = globalRecord(entry, scenes, 'bookSceneId');
      if (global) used.add(global.id);
      // Old imports may store only identity and title. Explicitly blank
      // chapter fields still take precedence over the book's current plan.
      const scene = { ...entry, detail: entry.detail ?? global?.detail };
      let place = placeFor(scene, locations, locationNames, links.get(entry.id));
      if (!place && scene.place == null && !scene.location && global) {
        place = placeFor(global, places.byId, places.byName, edges.get(global.id));
        scene.place = global.place;
      }
      return point('scene', scene, place, global, chapter, index + 1);
    });
    if (!scenesHere.length) {
      const place = locations.size === 1 ? locations.values().next().value : undefined;
      const stop = point('chapter', { name: chapter.title || '第' + (index + 1) + '章',
        detail: chapter.autoOutline?.goal || '' }, place, null, chapter, index + 1);
      stop.beats = [...chapterBeats.keys()];
      relate(stop, null, aliases, null, chapterBeats, peopleIds);
      stops.push(stop);
      continue;
    }
    const unbound = attachBeats(scenesHere, events.values());
    for (const stop of scenesHere) {
      stop.chapterBeats = unbound;
      const template = byScene.get(stop.sceneId);
      if (template) stop.beats = unique([...stop.beats, ...template.beats]);
      relate(stop, links.get(stop.localSceneId), aliases, evidence.get(stop.sceneId), chapterBeats, peopleIds);
      stops.push(stop);
    }
  }

  for (const stop of planned) {
    if (used.has(stop.sceneId)) continue;
    relate(stop, edges.get(stop.sceneId), null, null, beats.byId);
    stops.push(stop);
  }
  if (!planned.length && !stops.some(stop => stop.kind === 'scene')) {
    const assigned = new Set(stops.flatMap(stop => stop.beats));
    const locations = names(places.byId.values());
    for (const id of freeBeats) {
      if (assigned.has(id)) continue;
      const beat = beats.byId.get(id);
      const matches = mentions(text(beat), locations);
      const stop = point('beat', beat, matches.length === 1 && places.byId.get(matches[0]));
      stop.beats.push(id);
      relate(stop, null, null, null, beats.byId);
      stops.push(stop);
    }
  }
  if (!stops.length) for (const place of places.all) stops.push(point('place', place, place));
  return { stops, people: people.all, places: places.all, beats: beats.all };
}
