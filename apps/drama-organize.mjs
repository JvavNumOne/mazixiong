import { dramaPromptLimit, seriesAssets } from '../public/drama/adaptation.js';
import { catalogSnapshot, catalogStamp, catalogShot } from '../public/drama/production.js';
import { HttpError } from './database.mjs';

const normalize = (name) => name.normalize('NFKC').replace(/\s+/gu, '');
const unique = (ids) => [...new Set(ids)].sort((a, b) => a - b);
const labels = { people: '核对人物别名与身份', looks: '比对同一时期的造型', scenes: '核对场景布局与状态' };
const trim = (text, width) => text.slice(0, width).toWellFormed();

// Only derived records go into the model request. No project, snapshot,
// original chapter body, local paths, media or previous prompts.
export function organizationTasks(state, title) {
  const { characters, scenes, chapters, summary } = state.bible;
  const tasks = [];
  const add = (scope, groups, extra = {}, limit = Infinity) => {
    const base = { title, requirements: {}, scope, ...extra };
    const room = dramaPromptLimit - JSON.stringify(base).length - 64;
    const pages = [];
    let size = 0,
      count = 0;
    for (const group of groups) {
      const length = JSON.stringify(group).length;
      if (length > room) throw new HttpError(400, '单组资料过长，请缩短资料描述后再整理。');
      if (!pages.length || size + length > room || count >= limit) {
        pages.push([]);
        size = count = 0;
      }
      pages.at(-1).push(...group);
      size += length;
      count++;
    }
    pages.forEach((rows, i) =>
      tasks.push({
        key: scope + i,
        label: labels[scope] + (pages.length > 1 ? ' · ' + (i + 1) + ' / ' + pages.length : ''),
        kind: 'organize',
        input: { ...base, rows },
      }),
    );
  };
  const notes = Object.values(chapters || {});
  const people = [],
    looks = new Map();
  let id = 0;
  characters.forEach((c, i) => {
    const episodes = unique(c.looks.flatMap((v) => v.episodes));
    people.push([[i + 1, c.name, c.identity, episodes, trim(c.looks.map((v) => v.period).join('、'), 100)]]);
    for (const v of c.looks) {
      id++;
      if (v.archived) continue;
      const key = JSON.stringify([i, normalize(v.period)]);
      if (!looks.has(key)) looks.set(key, []);
      looks.get(key).push([id, i + 1, c.name, v.period, v.description, v.episodes]);
    }
  });
  add('people', people, {
    summary: trim(summary, 5000),
    notes: notes.length <= 400 ? notes.map((v) => [v.number, trim(v.synopsis, Math.floor(24000 / notes.length))]) : [],
  });
  add(
    'scenes',
    scenes.flatMap((v, i) => (v.archived ? [] : [[[i + 1, v.name, v.description, v.episodes]]])),
  );
  add(
    'looks',
    [...looks.values()].filter((g) => g.length > 1),
    {},
    65,
  );
  if (!tasks.length) throw new HttpError(400, '没有可整理的资料。');
  return tasks;
}

export function prepareOrganization(s, spec) {
  if (!s.bible || s.pending || !s.configured) throw new HttpError(409, '请先完成全剧资料分析。');
  if (s.organization) throw new HttpError(409, '本版资料已整理。可以查看合并记录或还原原版。');
  const tasks = organizationTasks(s, spec.source.title);
  const saved = s.organizing?.id === spec.organizeId ? s.organizing.results : {};
  const pending = tasks.filter(({ key }) => !saved[key]);
  const plan = {
    before: tasks.length - pending.length,
    counts: { organize: pending.length },
    waves: { organize: Math.ceil(pending.length / spec.concurrency) },
  };
  return { tasks, pending, saved, plan };
}

function grouping(count, proposals, allow) {
  const root = Array.from({ length: count }, (_, i) => i);
  const claimed = new Set();
  const accepted = [];
  for (const { ids, reason } of proposals) {
    const members = ids.map((id) => id - 1);
    if (
      members.length < 2 ||
      new Set(members).size !== members.length ||
      members.some((i) => !Number.isSafeInteger(i) || i < 0 || i >= count || claimed.has(i)) ||
      !allow(members)
    )
      continue;
    for (const i of members) {
      root[i] = members[0];
      claimed.add(i);
    }
    accepted.push({ members, reason });
  }
  const buckets = new Map();
  root.forEach((leader, i) => {
    if (!buckets.has(leader)) buckets.set(leader, [leader]);
    if (leader !== i) buckets.get(leader).push(i);
  });
  return { buckets: [...buckets.values()], accepted };
}

const same = (values) => new Set(values).size === 1;
function aliases(list, ids) {
  const names = ids.flatMap((i) => [list[i].name, ...(list[i].aliases || [])]);
  return [...new Set(names)].filter((name) => name !== names[0]);
}
function sameState(scenes) {
  const conflicts = [
    [/白日|白天|正午|午后|上午|清晨|日间/u, /深夜|夜间|入夜|夜晚|雨夜|夜半/u],
    [/雨夜|降雨|大雨|雨中|暴雨/u, /晴天|晴日|无雨/u],
    [/断桥前|断裂前|损毁前/u, /断桥后|断裂后|损毁后/u],
    [/回忆|闪回/u, /当下|现时/u],
  ];
  return !conflicts.some(([a, b]) => scenes.some((x) => a.test(x.name)) && scenes.some((x) => b.test(x.name)));
}

// All proposals refer to one-based IDs in a single frozen catalog. Never
// infer equivalence from similar names, chain suggestions, or lose a binding.
export async function applyOrganization(s, tasks, results) {
  const before = catalogSnapshot(s);
  const { characters, scenes } = before;
  const assets = seriesAssets(s.bible);
  const lookCount = assets.length - scenes.length;
  const proposals = { people: [], looks: [], scenes: [] };
  const featured = new Set();
  for (const { key, input } of tasks) {
    const result = results[key];
    if (!result) throw new HttpError(409, '还有资料未完成核对，未更改当前版本。');
    const ids = new Set(input.rows.map((row) => row[0]));
    for (const item of result.merges) if (item.ids.every((i) => ids.has(i))) proposals[input.scope].push(item);
    if (input.scope === 'people') for (const id of result.featured) if (ids.has(id)) featured.add(id - 1);
  }
  const protectedAsset = (i) =>
    assets[i].archived ||
    assets[i].assigned?.length ||
    s.images?.[i]?.length ||
    s.priorAssets?.[i]?.length ||
    (s.descriptions?.[i] != null && s.descriptions[i] !== assets[i].description);
  const people = grouping(
    characters.length,
    proposals.people,
    (ids) => same(ids.map((i) => s.voices?.[i] ?? 0)) && ids.every((i) => !characters[i].looks.some((v) => v.archived)),
  );
  const sceneGroups = proposals.scenes.flatMap(({ ids, reason }) => {
    const memory = (i) => /回忆|所忆|闪回/u.test(scenes[i - 1].name);
    return [ids.filter(memory), ids.filter((i) => !memory(i))].map((ids) => ({ ids, reason }));
  });
  const places = grouping(
    scenes.length,
    sceneGroups,
    (ids) => ids.every((i) => !protectedAsset(lookCount + i)) && sameState(ids.map((i) => scenes[i])),
  );
  const originals = characters.flatMap((p) => p.looks);
  // Two aliases may each carry the same costume. Cross-role consolidation
  // requires a validated identity merge AND matching period, episodes and text.
  const owner = [];
  people.buckets.forEach((group) =>
    group.forEach((i) => {
      owner[i] = group[0];
    }),
  );
  const copies = new Map();
  originals.forEach((v, i) => {
    const key = JSON.stringify([
      owner[assets[i].person],
      normalize(v.period),
      unique(v.episodes),
      normalize(v.description)
        .replace(/[\p{P}以与和]/gu, '')
        .replaceAll('无妆', '素面'),
    ]);
    if (!copies.has(key)) copies.set(key, []);
    copies.get(key).push(i + 1);
  });
  for (const ids of copies.values())
    if (ids.length > 1) proposals.looks.push({ ids, reason: '同一角色、时期及出场集，造型描述一致。' });
  const looks = grouping(
    lookCount,
    proposals.looks,
    (ids) =>
      ids.every((i) => !protectedAsset(i)) &&
      same(ids.map((i) => owner[assets[i].person])) &&
      same(ids.map((i) => normalize(assets[i].period))),
  );
  const newCatalog = { characters: [], scenes: [] };
  const oldToNew = [],
    selected = [],
    voices = {};
  const bind = (ids) => {
    for (const id of ids) oldToNew[id] = selected.length;
    selected.push(ids[0]);
  };
  const join = (items, ids) => ({
    ...items[ids[0]],
    episodes: unique(ids.flatMap((i) => items[i].episodes)),
  });
  for (const members of people.buckets) {
    const person = characters[members[0]];
    const variants = [];
    for (const ids of looks.buckets) {
      if (!members.includes(assets[ids[0]].person)) continue;
      variants.push(join(originals, ids));
      bind(ids);
    }
    voices[newCatalog.characters.length] = s.voices?.[members[0]] ?? 0;
    newCatalog.characters.push({
      ...person,
      aliases: aliases(characters, members),
      featured: members.some((i) => featured.has(i)),
      looks: variants,
    });
  }
  for (const ids of places.buckets) {
    newCatalog.scenes.push({
      ...join(scenes, ids),
      aliases: aliases(scenes, ids),
      ...(ids.length > 1 ? { versions: ids.map((i) => scenes[i]) } : {}),
    });
    bind(ids.map((i) => lookCount + i));
  }
  const mapId = (id) => {
    if (id == null || id < 0) return id;
    if (!Number.isInteger(oldToNew[id])) throw new HttpError(409, '发现无法对应的分镜引用，未更改资料。');
    return oldToNew[id];
  };
  const updated = before.refs.map(([i, k, q, version]) => [
    i,
    k,
    {
      look: mapId(q.look),
      scene: mapId(q.scene),
      others: [...new Set((q.others || []).map(mapId))].filter((v) => v !== mapId(q.look)),
    },
    version,
  ]);
  const changes = [];
  for (const [type, group, list] of [
    ['人物', people, characters],
    ['造型', looks, assets],
    ['场景', places, scenes],
  ]) {
    for (const { members, reason } of group.accepted) {
      const names = members.map((i) => list[i].label || list[i].name);
      changes.push({
        type,
        names,
        reason,
        episodes: unique(members.flatMap((i) => list[i].episodes || list[i].looks.flatMap((v) => v.episodes))),
      });
    }
  }
  const selection = s.asset;
  const newAssets = seriesAssets(newCatalog);
  const descriptions = selected.map((v, i) => (protectedAsset(v) ? s.descriptions[v] : newAssets[i].description));
  const images = selected.map((v) => s.images?.[v] || []);
  const priorAssets = {};
  selected.forEach((v, i) => {
    if (s.priorAssets?.[v]) priorAssets[i] = s.priorAssets[v];
  });
  Object.assign(s.bible, newCatalog);
  for (const [i, k, refs, version] of updated) Object.assign(catalogShot(s, i, k, version), refs);
  Object.assign(s, {
    voices,
    descriptions,
    images,
    priorAssets,
    refs: images.map((a) => a.length),
    asset: mapId(selection) ?? 0,
  });
  s.organization = { before, selection, changes, stamp: await catalogStamp(s) };
  delete s.organizing;
}
