export const mapLimits = {
  characters: 24, relations: 32, locations: 16, scenes: 16, beats: 30,
  customGroups: 8, customNodes: 12, groupName: 20,
  name: 48, short: 96, detail: 240, world: 1600, chapterWorld: 1000,
};

// A single scene may have a small cast. The whole novel may span generations.
export const bookMapLimits = { ...mapLimits, characters: 5000, relations: 12000, locations: 4000, scenes: 8000 };

export const graphKinds = { person: 'characters', place: 'locations', scene: 'scenes' };
export const graphLabels = { person: '人物', place: '地点', scene: '场景', custom: '自定义' };

export function emptyStoryMap() {
  return { world: '', activeScene: '', characters: [], relations: [], locations: [], scenes: [], beats: [], customGroups: [], positions: {} };
}

export function prepareStoryMap(map) {
  map.locations ??= [];
  map.positions ??= {};
  map.customGroups ??= [];
  for (const scene of map.scenes) {
    const name = scene.place.trim();
    if (scene.location || !name) continue;
    let location = map.locations.find(place => place.name.trim() === name);
    if (!location) {
      location = { id: `place-${scene.id}`, name, detail: '' };
      map.locations.push(location);
    }
    scene.location = location.id;
  }
}

export function currentScene(map) {
  return map.scenes.find(scene => scene.id === map.activeScene && scene.name.trim());
}

// The editor caps new entries. Keep all saved settings in a writing request, including older drafts.
const text = value => typeof value === 'string' ? value.trim() : '';
const items = value => Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : [];
const hasContent = entry => Object.values(entry).some(Boolean);
const kind = value => Object.hasOwn(graphLabels, value) ? value : 'person';

export function graphKey(type, id) { return `${kind(type)}:${id}`; }

export function graphEntries(map) {
  const standard = Object.entries(graphKinds).flatMap(([type, collection]) =>
    (map[collection] || []).map(item => ({ kind: type, item })));
  const custom = (map.customGroups || []).flatMap(group =>
    group.nodes.map(item => ({ kind: 'custom', group, item })));
  return [...standard, ...custom];
}

export function readWritingMap(value) {
  const source = value || {};
  const scene = item => ({ name: text(item?.name), place: text(item?.place), detail: text(item?.detail) });
  const active = scene(source.activeScene);
  return {
    world: text(source.world),
    chapterWorld: text(source.chapterWorld),
    activeScene: hasContent(active) ? active : null,
    scenes: items(source.scenes).map(scene).filter(hasContent),
    locations: items(source.locations).map(item => ({ name: text(item.name), detail: text(item.detail) })).filter(hasContent),
    characters: items(source.characters).map(item => ({
      name: text(item.name), role: text(item.role), personality: text(item.personality),
      ...(['active', 'absent', 'dead'].includes(item.status) ? { status: item.status } : {}),
      ...(text(item.state) ? { state: text(item.state) } : {}),
    })).filter(hasContent),
    customGroups: items(source.customGroups).map(group => ({
      name: text(group.name),
      nodes: items(group.nodes).map(item => ({
        name: text(item.name), detail: text(item.detail),
      })).filter(hasContent),
    })).filter(group => group.name || group.nodes.length),
    relations: items(source.relations).map(item => ({
      from: text(item.from), to: text(item.to), fromKind: kind(item.fromKind), toKind: kind(item.toKind),
      fromGroup: text(item.fromGroup), toGroup: text(item.toGroup),
      label: text(item.label), detail: text(item.detail),
    })).filter(item => item.from && item.to),
    beats: items(source.beats).map(item => ({
      name: text(item.name), detail: text(item.detail), scene: text(item.scene), done: item.done === true,
    })).filter(hasContent),
  };
}

function entryName(entry) {
  return entry && (text(entry.item.name) || `（未命名${entry.group?.name || graphLabels[entry.kind]}）`);
}

export function writingMapFor(story, chapter) {
  const map = chapter.map || emptyStoryMap();
  const entries = new Map(graphEntries(map).map(entry => [graphKey(entry.kind, entry.item.id), entry]));
  const scenes = map.scenes.map(scene => ({
    ...scene, place: text(entries.get(graphKey('place', scene.location))?.item.name) || scene.place,
  }));
  const activeScene = scenes.find(scene => scene.id === map.activeScene);
  return readWritingMap({
    world: story.world, chapterWorld: map.world, activeScene,
    scenes: scenes.filter(item => item !== activeScene),
    characters: map.characters, locations: map.locations, customGroups: map.customGroups,
    relations: map.relations.map(item => {
      const from = entries.get(graphKey(item.fromKind, item.from));
      const to = entries.get(graphKey(item.toKind, item.to));
      return { ...item, from: entryName(from), to: entryName(to), fromGroup: from?.group?.name, toGroup: to?.group?.name };
    }),
    beats: map.beats.map(item => ({ ...item, scene: entryName(entries.get(graphKey('scene', item.scene))) })),
  });
}
