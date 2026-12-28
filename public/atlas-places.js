const clean = value => String(value || '').trim();
const normalized = value => clean(value).normalize('NFKC').toLowerCase().replace(/\s+/gu, '');

// Keep ambiguity explicit. A third appearance of either namesake must not
// turn a non-unique name (or a multi-location scene) back into a unique one.
function remember(index, key, id) {
  if (!key) return;
  if (!index.has(key)) index.set(key, id);
  else if (index.get(key) !== id) index.set(key, null);
}

export function groupPlaces(path, places = []) {
  const byId = new Map(), globalNames = new Map();
  for (const place of places) {
    byId.set(place.id, place);
    if (!place.local && !place.derived) remember(globalNames, normalized(place.name), place.id);
  }

  const locations = new Map();
  function location(stop) {
    const item = byId.get(stop.placeId);
    const label = clean(stop.place) || clean(item?.name);
    const key = normalized(label);
    const explicit = item?.local || item?.derived ? item.bookLocationId : stop.placeId;
    const placeId = explicit || globalNames.get(key) || '';
    if (!placeId && !key) return '';
    const id = placeId ? 'place:' + placeId : 'place-name:' + key;
    if (!locations.has(id)) {
      const name = clean(byId.get(placeId)?.name) || label;
      locations.set(id, { id, name, placeId });
    }
    return id;
  }

  // Resolve membership before emitting hubs, so an early visit without a
  // place can inherit a later, unambiguous place without changing story order.
  const sceneLocations = new Map();
  const visits = path.map(stop => {
    const place = location(stop);
    const scene = stop.kind === 'scene';
    if (scene && place) remember(sceneLocations, stop.sceneId, place);
    return { stop, place, scene, key: scene ? normalized(stop.name) : '' };
  });
  const namesAt = new Map();
  for (const visit of visits) {
    const { scene, stop, key } = visit;
    if (!scene || !stop.sceneId) continue;
    visit.place ||= sceneLocations.get(stop.sceneId) || '';
    if (!namesAt.has(visit.place)) namesAt.set(visit.place, new Map());
    remember(namesAt.get(visit.place), key, stop.sceneId);
  }

  const hubs = [], unplaced = [], hubFor = new Map(), byHub = new Map();
  for (const { stop, place, scene, key } of visits) {
    if (!place && !scene) {
      unplaced.push(stop);
      continue;
    }
    const sceneId = scene ? stop.sceneId || namesAt.get(place)?.get(key) || '' : '';
    const sceneKey = !scene ? 'unassigned' : sceneId ? 'scene:' + sceneId : 'scene-name:' + key;
    const id = place || sceneKey;
    let record = byHub.get(id);
    if (!record) {
      const site = locations.get(place);
      const hub = {
        id, name: site?.name || clean(stop.name), placeId: site?.placeId || '', sceneOnly: !place,
        scenes: [], stops: [], chapterCount: 0,
      };
      record = { hub, chapters: new Set(), groups: new Map() };
      byHub.set(id, record);
      hubs.push(hub);
    }
    const { hub, chapters, groups } = record;
    if (!groups.has(sceneKey)) {
      const group = { id: sceneKey, name: scene ? clean(stop.name) : '未细分场景', sceneId, stops: [] };
      groups.set(sceneKey, group);
      hub.scenes.push(group);
    }
    groups.get(sceneKey).stops.push(stop);
    hub.stops.push(stop);
    if (stop.chapterId || stop.chapterNumber) chapters.add(stop.chapterId || stop.chapterNumber);
    hub.chapterCount = chapters.size;
    hubFor.set(stop, hub);
  }
  return { hubs, unplaced, hubFor };
}
