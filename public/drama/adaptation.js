// A completed chunk is a resumable checkpoint, never a replacement for missing chapters.
export function batches(chapters, budget = 10500) {
  const groups = [];
  let group = [],
    size = 0;
  for (const { number, title, text } of chapters) {
    if (!text.trim()) continue;
    for (let at = 0; at < text.length; ) {
      let end = Math.min(text.length, at + budget);
      if (end < text.length) {
        const split = Math.max(...['。', '！', '？', '\n'].map((mark) => text.lastIndexOf(mark, end - 1)));
        if (split > at + budget * 0.7) end = split + 1;
        else if (/[\uDC00-\uDFFF]/u.test(text[end])) end--;
      }
      const part = text.slice(at, end);
      if (size + part.length > budget || group.length === 6 || group.some((c) => c.number === number)) {
        groups.push(group);
        group = [];
        size = 0;
      }
      group.push({ number, title, text: part, continued: at > 0, more: end < text.length });
      size += part.length;
      at = end;
    }
  }
  if (group.length) groups.push(group);
  return groups;
}

export async function requestDrama(workspace, kind, input, signal) {
  const response = await fetch('/api/drama', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspace, kind, input }),
  });
  const packet = await response.json().catch(() => null);
  if (!response.ok || !packet?.result)
    throw new Error(
      response.status === 404
        ? '当前码字熊 API 尚未加载短剧接口，请更新服务。'
        : packet?.message || '模型没有返回可用结果，请重试。',
    );
  return packet;
}

export function seriesAssets(bible) {
  const actors = bible.characters.flatMap((person, i) =>
    person.looks.map((look) => ({
      name: person.name,
      person: i,
      period: look.period,
      label: person.name + ' · ' + look.period,
      // Clean portraits include their own age and face. A biography may describe
      // a much later age, narrative actions or changes of identity.
      description: look.portrait ? look.description : person.identity + '\n' + look.description,
      ...(look.cues?.length ? { cues: look.cues } : {}),
      episodes: look.episodes,
      assigned: look.assigned,
      type: 'look',
      archived: !!look.archived,
    })),
  );
  const scenes = bible.scenes.map((scene) => ({ ...scene, label: scene.name, type: 'scene' }));
  return [...actors, ...scenes].map((entry, i) => ({ ...entry, id: i + 1 }));
}

// Keep original catalog IDs. A scene with no chapter assignment cannot silently
// make the entire series eligible, even when a chapter has no scene at all.
export const appearsIn = (asset, number) =>
  !asset.archived && (asset.episodes.includes(number) || !!asset.assigned?.includes(number));

export function distinctCast(ids, personFor) {
  const seen = new Set();
  return ids.filter((id) => {
    const person = personFor(id) ?? 'id:' + id;
    if (seen.has(person)) return false;
    seen.add(person);
    return true;
  });
}

// A generation can contain several successive sets of references. Keep
// single-look selection within each scene, never across a flashback.
export const shotSections = (q) => q?.sections?.length ? q.sections : [q];
export const endingScene = (q) => shotSections(q).at(-1)?.scene;
const partIds = (q) => [q.look, ...(q.others || []), q.scene].filter((i) => i >= 0);
export const assetIds = (shot) => [...new Set(shotSections(shot).flatMap(partIds))];
export function shotAssets(shot, list) {
  return [...new Set(shotSections(shot).flatMap((q) => distinctCast(partIds(q), (id) => list[id]?.person)))];
}

// Store counts rather than copies of editable dialogue or camera directions.
export function sectionTimes(q) {
  let time = 0, cut = 0, line = 0;
  return (q.sections || []).map((part) => {
    const row = { part, start: time, end: time + part.seconds, cut, line };
    time = row.end;
    cut += part.cutCount;
    line += part.lineCount;
    return row;
  });
}

export function sectionLabels(q, list) {
  return sectionTimes(q).map(({ part, start, end, cut, line }) => {
    const names = shotAssets(part, list).map((id) => list[id]?.label).filter(Boolean);
    const range = (n, count) => count === 1 ? String(n + 1) : (n + 1) + '–' + (n + count);
    return [start + '–' + end + ' 秒', names.join('、') || '空镜',
      '镜头 ' + range(cut, part.cutCount), part.lineCount ? '对白 ' + range(line, part.lineCount) : '无对白'].join(' · ');
  });
}

// Older scripts put the local timecode at the start of the camera line.
// Shift just that prefix, leaving dialogue, focal lengths and prose alone.
function joinedCuts(parts, times) {
  let offset = 0;
  return parts.flatMap((q, i) => {
    const start = offset;
    offset += times[i];
    if (!start) return q.cuts;
    return q.cuts.map((cut) => {
      if (!cut.camera) return cut;
      const camera = cut.camera.replace(
        /^(\s*)(\d+(?:\.\d+)?)(\s*(?:秒|s)?\s*[-–—~～至到]\s*)(\d+(?:\.\d+)?)(\s*(?:秒|s))/iu,
        (raw, space, a, dash, b, unit) => +a < +b && +b <= times[i]
          ? space + (start + Number(a)) + dash + (start + Number(b)) + unit : raw,
      );
      return { ...cut, camera };
    });
  });
}

export function combineParts(parts, times) {
  const first = parts[0];
  const sequence = (key) => parts.map((q) => q[key]).filter(Boolean).join('；');
  const sections = parts.flatMap((q, i) => q.sections || [{
    seconds: times[i], scene: q.scene, look: q.look, others: q.others,
    cutCount: q.cuts.length, lineCount: q.dialogue.length,
  }]);
  return {
    look: first.look, scene: first.scene, others: first.others, feed: first.feed,
    ...(first.videoJoin ? { videoJoin: first.videoJoin } : {}),
    ...(first.native != null ? { native: first.native } : {}),
    opening: first.opening, tail: parts.at(-1).tail, action: sequence('action'),
    camera: sequence('camera'), sound: sequence('sound'), sections,
    cuts: joinedCuts(parts, times), dialogue: parts.flatMap((q) => q.dialogue),
  };
}

// The catalog filter must never change what an episode will be billed for.
// Ignore stale mod entries left after cutting the script down to fewer shots.
export function episodeCatalog(s, i, usedOnly, list) {
  const e = s.episodes[i];
  const used = new Set(e.plan.flatMap((_, j) => shotAssets(e.mod[j], list)));
  return list.filter((a, k) => used.has(k) || (!usedOnly && appearsIn(a, i + 1)));
}

// Version numbers are positions in the existing append-only image history.
// A shared revision can leave already filmed episodes on their original picks.
export function visibleReference(file, episode) {
  return file.referenceEpisode == null
    ? episode == null || !file.protectedEpisodes?.includes(episode)
    : file.referenceEpisode === episode;
}

// Older builds saved recovered artwork and all batch remakes as local, with
// no scope choice. Only inherit a legacy pick backed by a filmed shot in the
// same catalog slot. Never match by character name, copy a file or edit history.
function filmedReference(s, files, source, target) {
  const id = s.images.indexOf(files);
  const e = s.episodes[source];
  if (id < 0 || !e) return false;
  const list = seriesAssets(s.bible);
  const item = list[id];
  if (!item || item.archived) return false;
  const variant = (ep) => item.versions?.find((v) => v.episodes.includes(ep + 1));
  if (variant(source) !== variant(target)) return false;
  return [e, ...(e.scriptHistory || [])].some((cut) => cut.plan?.some((_, j) => {
    const q = cut.mod?.[j];
    return q?.files?.[q.take] && shotAssets(q, list).includes(id);
  }));
}

export function referenceVersion(files, episode, project) {
  if (!files?.length) return 0;
  const direct = files.findLastIndex((f) => visibleReference(f, episode));
  if (!project || !episode || files[direct]?.referenceEpisode != null) return direct + 1;
  for (let i = files.length - 1; i > direct; i--) {
    const f = files[i];
    if (f.referenceEpisode != null && f.referenceEpisode < episode && !f.episodeOnly &&
        filmedReference(project, files, f.referenceEpisode, episode)) return i + 1;
  }
  return direct + 1;
}
export function referenceFile(files, episode, project) {
  const version = referenceVersion(files, episode, project);
  return version ? files[version - 1] : undefined;
}

export function referenceBatch(s, list = seriesAssets(s.bible)) {
  const scripted = !!s.episodes[s.ep].plan.length;
  const items = episodeCatalog(s, s.ep, scripted, list);
  const versions = Object.fromEntries(items.map(({ id }) => [id - 1, s.images[id - 1]?.length || 0]));
  const missing = items.filter((a) => !referenceVersion(s.images[a.id - 1], s.ep, s));
  return { scripted, items, missing, indices: missing.map((a) => a.id - 1), versions };
}

// A retry is relative to the history length at submission, not to the
// presence of any file. Legacy jobs only ever requested missing images.
export function pendingReferences(s, indices, versions = {}) {
  return indices.filter((i) => (s.images[i]?.length || 0) === (versions[i] ?? 0));
}

const normalize = (name) => name.trim().replace(/\s+/gu, '');
function reconcile(bibles, main) {
  const { aliases, ...merged } = structuredClone(main);
  // Use only explicit model-provided mappings. Similar-looking names or
  // costumes are insufficient evidence that two roles or periods coincide.
  const table = (pairs = []) => new Map(pairs.map(({ from, to }) => [normalize(from), to]));
  const people = table(aliases?.characters),
    places = table(aliases?.scenes);
  const periods = new Map(
    (aliases?.looks ?? []).map((v) => [JSON.stringify([normalize(v.character), normalize(v.from)]), v.to]),
  );
  const extend = (target, sources, key, combine) => {
    for (const item of sources) {
      const previous = target.find((v) => normalize(v[key]) === normalize(item[key]));
      if (previous) combine(previous, item);
      else target.push(structuredClone(item));
    }
  };
  const union = (a, b) => {
    a.episodes = [...new Set([...a.episodes, ...b.episodes])].sort((x, y) => x - y);
  };
  for (const bible of bibles) {
    const roles = aliases
      ? bible.characters.map((c) => {
          const name = people.get(normalize(c.name)) ?? c.name;
          const looks = c.looks.map((look) => ({
            ...look,
            period: periods.get(JSON.stringify([normalize(name), normalize(look.period)])) ?? look.period,
          }));
          return { ...c, name, looks };
        })
      : bible.characters;
    const scenes = aliases
      ? bible.scenes.map((q) => ({ ...q, name: places.get(normalize(q.name)) ?? q.name }))
      : bible.scenes;
    extend(merged.characters, roles, 'name', (a, b) => extend(a.looks, b.looks, 'period', union));
    extend(merged.scenes, scenes, 'name', union);
  }
  return merged;
}

// The first batch fixes a shared reference. A split chapter must see its
// preceding part. Windows depend on source positions, never completion order
// or cache holes, so retries reconstruct the same context.
function readWindows(groups, limit) {
  const windows = [];
  for (let start = 0; start < groups.length; ) {
    let end = start + 1;
    if (start) while (end < groups.length && end - start < limit && !groups[end][0].continued) end++;
    windows.push({ start, end });
    start = end;
  }
  return windows;
}
function slices(items, limit) {
  const result = [];
  for (let i = 0; i < items.length; i += limit) result.push(items.slice(i, i + limit));
  return result;
}
function* reductions(n) {
  for (let level = 0; n > 1; level++, n = Math.ceil(n / 3)) {
    const sections = [];
    for (let i = 0; i + 1 < n; i += 3) sections.push({ key: 'merge' + level + '-' + i, i });
    yield { level, sections };
  }
}

const excerpt = (text, n) => text.slice(0, n).toWellFormed();
// A late reduction can contain thousands of variants. Keep the timeline,
// names and episode links intact. Only shorten visual notes in the model's
// copy. The checkpoint is always assembled from the full source records.
export const dramaPromptLimit = 115000;
function reductionInput(context, analyses, resolveNames) {
  const input = { ...context, analyses, ...(resolveNames ? { resolveNames: true } : {}) };
  if (JSON.stringify(input).length <= dramaPromptLimit) return input;
  for (const width of [96, 64, 48, 32, 24, 16, 8, 4, 1]) {
    const note = (value) => excerpt(value.trim(), width);
    const compact = {
      ...context,
      resolveNames: true,
      compact: true,
      analyses: analyses.map(({ summary, characters, scenes }) => ({
        summary,
        characters: characters.map((c) => [
          c.name,
          note(c.identity),
          c.looks.map((v) => [v.period, note(v.description), v.episodes]),
        ]),
        scenes: scenes.map((v) => [v.name, note(v.description), v.episodes]),
      })),
    };
    if (JSON.stringify(compact).length <= dramaPromptLimit) return compact;
  }
  throw new Error('全剧名称和剧情摘要已超出单次汇总上限。已保留完成的批次，请分卷处理。');
}

function remember(known, { characters, scenes }) {
  for (const c of characters) {
    for (const look of c.looks) {
      const key = JSON.stringify([normalize(c.name), normalize(look.period)]);
      if (!known.has(key))
        known.set(key, {
          name: c.name,
          identity: excerpt(c.identity, 90),
          period: look.period,
          look: excerpt(look.description, 110),
        });
    }
  }
  for (const scene of scenes) {
    const key = JSON.stringify([normalize(scene.name)]);
    if (!known.has(key)) known.set(key, { scene: scene.name, layout: excerpt(scene.description, 130) });
  }
}
function continuity(known, groups, start, index) {
  const previous = groups[index - 1]?.at(-1);
  const next = groups[index + 1]?.[0];
  return {
    through: groups[start - 1].at(-1).number,
    references: [...known.values()].slice(0, 48),
    previous: previous && { number: previous.number, ending: previous.text.slice(-900).toWellFormed() },
    next: next && { number: next.number, opening: excerpt(next.text, 350) },
    interval: groups
      .slice(start, index)
      .flat()
      .map((c) => ({ number: c.number, title: c.title, ending: c.text.slice(-250).toWellFormed() })),
  };
}

// The account worker admits a whole window before launching it and serializes
// successful commits. The standalone workspace keeps its original serial path.
async function dispatch(tasks, commit, { call, report, parallel }) {
  if (!tasks.length) return;
  if (parallel) return parallel.run(tasks, commit);
  for (const task of tasks) {
    report(task.label);
    await commit(task, await call(task.kind, task.input));
  }
}

export async function analyzeAll({
  chapters,
  context,
  call,
  cache = {},
  checkpoint = () => {},
  report = () => {},
  parallel,
}) {
  const groups = batches(chapters);
  if (!groups.length) throw new Error('请选择有正文的小说。');
  const results = [],
    known = new Map(),
    limit = parallel?.limit || 1;
  const save = async ({ key, kind, input, originals }, packet) => {
    if (kind === 'unify' && input.resolveNames && packet.result.aliases) {
      // The model returns narrative decisions and explicit renames only.
      // Preserve full, exportable results in the existing checkpoint format.
      const { summary, aliases } = packet.result;
      const combined = reconcile(originals, { summary, aliases, characters: [], scenes: [] });
      packet = { ...packet, result: { ...combined, aliases } };
    }
    cache[key] = packet;
    await checkpoint(cache);
  };
  for (const { start, end } of readWindows(groups, limit)) {
    const tasks = [];
    const prior = results.at(-1);
    for (let i = start; i < end; i++) {
      const key = 'part' + i;
      if (cache[key]) continue;
      const group = groups[i];
      tasks.push({
        key,
        kind: 'analyze',
        label:
          '全文分析 · 第 ' +
          (i + 1) +
          ' / ' +
          groups.length +
          ' 批，原文第 ' +
          group[0].number +
          ' 至 ' +
          group.at(-1).number +
          ' 章',
        input: {
          ...context,
          chapters: group,
          ...(parallel ? { batchOnly: true } : {}),
          prior: prior
            ? {
                summary: prior.summary,
                characters: prior.characters.map((c) => c.name),
                scenes: prior.scenes.map((c) => c.name),
              }
            : null,
          ...(parallel && start ? { continuity: continuity(known, groups, start, i) } : {}),
        },
      });
    }
    await dispatch(tasks, save, { call, report, parallel });
    for (let i = start; i < end; i++) {
      const result = cache['part' + i].result;
      results.push(result);
      if (parallel) remember(known, result);
    }
  }
  const notes = {};
  for (const part of results)
    for (const ch of part.chapters) {
      const previous = notes[ch.number];
      notes[ch.number] = { ...ch, synopsis: [previous?.synopsis, ch.synopsis].filter(Boolean).join('\n') };
    }
  let work = results.map(({ summary, characters, scenes }) => ({ summary, characters, scenes }));
  let foldAliases = !!parallel || Object.values(cache).some((p) => p?.result?.aliases);
  for (const { level, sections } of reductions(work.length)) {
    const missing = sections.filter(({ key }) => !cache[key]);
    for (const window of slices(missing, limit)) {
      const tasks = window.map(({ key, i }) => {
        const originals = work.slice(i, i + 3);
        const input = reductionInput(context, originals, foldAliases);
        if (input.resolveNames) foldAliases = true;
        return {
          key,
          kind: 'unify',
          label: '统一全剧人物、时期和场景 · 第 ' + (level + 1) + ' 轮 ' + (i / 3 + 1) + ' / ' + sections.length,
          originals,
          input,
        };
      });
      await dispatch(tasks, save, { call, report, parallel });
    }
    // Only advance after every sibling has committed. A trailing singleton
    // carries forward without an extra model request.
    const next = sections.map(({ key, i }) => {
      const { aliases, ...result } = cache[key].result;
      return foldAliases && !aliases ? reconcile(work.slice(i, i + 3), result) : result;
    });
    if (work.length % 3 === 1) next.push(work.at(-1));
    work = next;
  }
  const bible = foldAliases ? work[0] : reconcile(results, work[0]);
  return { ...bible, chapters: notes, model: cache.part0.model };
}
// Capacity is a constraint, not a storyboard. Only enumerate feasible counts,
// never prescribe which second a scene must end on.
export function segmentOptions(target, cap, min = 1, durations) {
  if (![target, cap, min].every(Number.isInteger) || target < 1 || target > 120 || min < 1 || cap < min || cap > 120)
    throw new Error('请检查本集目标时长和单段时长限制。');
  const choices = durations
    ? [...new Set(durations.filter((n) => Number.isInteger(n) && n >= min && n <= cap))].sort((a, b) => a - b)
    : Array.from({ length: cap - min + 1 }, (_, i) => min + i);
  const counts = [];
  if (durations) {
    // Some models only accept a few presets, not necessarily at equal intervals.
    let sums = new Set([0]);
    for (let n = 1; n * min <= target && sums.size; n++) {
      const next = new Set();
      for (const sum of sums) for (const d of choices) if (sum + d <= target) next.add(sum + d);
      if (next.has(target)) counts.push(n);
      sums = next;
    }
  } else {
    for (let n = Math.ceil(target / cap); n * min <= target; n++) counts.push(n);
  }
  if (!counts.length) throw new Error('目标时长无法按当前模型分段，请调整目标时长或本集上限。');
  return { choices, counts };
}

export function fitSeconds(shots, target, cap, min = 1, durations) {
  if (!shots.length || shots.length * min > target || shots.length * cap < target)
    throw new Error('段数与目标时长不匹配，请重新生成。');
  const { choices, counts } = segmentOptions(target, cap, min, durations);
  if (!counts.includes(shots.length)) throw new Error('段数与模型支持的时长不匹配，请重新生成。');
  const times = shots.map((q) => q.seconds);
  if (times.some((n) => !Number.isSafeInteger(n) || n <= 0)) throw new Error('模型返回的时长不合法。');
  if (times.every((n) => choices.includes(n)) && times.reduce((a, b) => a + b, 0) === target) return times;

  // Correct rounding / unsupported durations with the least change to the
  // director's timings. A legal, naturally short scene stays short.
  let best = [{ cost: 0, times: [] }];
  for (const [i, seconds] of times.entries()) {
    const next = [];
    const remaining = times.length - i - 1;
    for (const [sum, prior] of best.entries()) {
      if (!prior) continue;
      for (const d of choices) {
        const end = sum + d;
        if (end + remaining * min > target) break;
        if (end + remaining * cap < target) continue;
        const cost = prior.cost + (d - seconds) ** 2;
        if (!next[end] || cost < next[end].cost) next[end] = { cost, times: [...prior.times, d] };
      }
    }
    best = next;
  }
  return best[target].times;
}

// The director can explicitly link a short insert or a return to the
// present. Ordinary scene changes and dramatic pauses remain hard cuts.
function storyGroups(shots, times, choices, people, canCombine) {
  const best = [{ count: 0, breaks: 0, shortest: Infinity }];
  for (let end = 1; end <= shots.length; end++) {
    const cast = new Set();
    const speakers = new Set();
    let seconds = 0, mostLooks = 0, timed = false;
    for (let start = end - 1; start >= 0; start--) {
      const q = shots[start];
      seconds += times[start];
      if (seconds > choices.at(-1)) break;
      if (start < end - 1) {
        const next = shots[start + 1];
        if (next.connection === '段内切换') timed = true;
        else if (next.connection !== '连续' || next.scene !== q.scene) break;
      }
      for (const id of q.cast) cast.add(id);
      for (const line of q.dialogue ?? []) speakers.add(line.speaker);
      mostLooks = Math.max(mostLooks, q.cast.length);
      if (!choices.includes(seconds)) continue;
      if (start < end - 1) {
        if (!timed && distinctCast([...cast], (id) => people.get(id)).length !== cast.size) break;
        if (speakers.size > 3) break;
        if (canCombine ? !canCombine(combineParts(shots.slice(start, end).map(toPart), times.slice(start, end)))
          : timed || cast.size > mostLooks) continue;
      }
      const count = best[start].count + 1;
      const breaks = best[start].breaks + Number(start > 0 && shots[start].connection === '段内切换');
      const shortest = Math.min(best[start].shortest, seconds);
      const other = best[end];
      if (!other || count < other.count || (count === other.count &&
          (breaks < other.breaks || (breaks === other.breaks && shortest > other.shortest))))
        best[end] = { start, end, seconds, count, breaks, shortest, timed };
    }
  }
  const groups = [];
  for (let end = shots.length; end; end = best[end].start) groups.push(best[end]);
  return groups.reverse();
}

function toPart(q) {
  return {
    action: q.action, camera: q.camera, opening: q.opening, tail: q.ending,
    feed: q.connection === '连续' || q.connection === '连续转折' ? 0 : 1,
    sound: q.sound, scene: q.scene - 1, look: q.cast.length ? q.cast[0] - 1 : -1,
    others: q.cast.slice(1).map((id) => id - 1), cuts: q.cuts, dialogue: q.dialogue,
  };
}

function combineShots(group, times) {
  const first = group[0], last = group.at(-1);
  if (group.length === 1) return first;
  const sequence = (field) => group.map((q) => q[field]).filter(Boolean).join('；');
  return {
    ...first,
    ending: last.ending,
    cast: [...new Set(group.flatMap((q) => q.cast))],
    action: sequence('action'),
    camera: sequence('camera'),
    sound: sequence('sound'),
    cuts: joinedCuts(group, times),
    dialogue: group.flatMap((q) => q.dialogue),
  };
}

export function sourceUnits(text) {
  const parts = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + 108);
    const breakAt = text.slice(start, end).search(/[。！？\n]/u);
    if (breakAt >= 0) end = start + breakAt + 1;
    else if (/[\uDC00-\uDFFF]/u.test(text[end])) end--;
    parts.push({ number: parts.length + 1, text: text.slice(start, end), start, end });
    start = end;
  }
  return parts;
}

// Allow new camera cuts, reaction shots and different durations. For each visit
// to a location preserve the cast and each person's ordered costume changes.
function staging(shots, people) {
  const visits = [];
  for (const { scene, cast } of shots) {
    if (visits.at(-1)?.scene !== scene) visits.push({ scene, looks: {} });
    const { looks } = visits.at(-1);
    for (const id of cast) {
      const history = (looks[people.get(id)] ??= []);
      if (history.at(-1) !== id) history.push(id);
    }
  }
  return visits;
}

export function scriptLock(episode, assets) {
  // Some old drafts have timings only, with no asset bindings to preserve.
  if (!episode.plan.some((_, i) => {
    const q = episode.mod[i];
    return q?.scene >= 0 || q?.look >= 0 || q?.others?.length;
  })) return null;
  const ids = new Set();
  const shots = episode.plan.flatMap((_, i) => {
    const shot = episode.mod[i];
    if (!shot?.sections) return [binding(shot, i, shot?.action)];
    return sectionTimes(shot).map(({ part, cut }) => binding(part, i, shot.cuts[cut]?.action));
  });
  function binding(q, i, action) {
    const looks = [q?.look, ...(q?.others || [])].filter((id) => id >= 0);
    if (assets[q?.scene]?.type !== 'scene' || looks.some((id) => assets[id]?.type !== 'look'))
      throw new Error('第 ' + (i + 1) + ' 段的原素材关联不完整，请先检查造型和场景。');
    const scene = assets[q.scene].id;
    const cast = distinctCast(looks, (id) => assets[id].person).map((id) => assets[id].id);
    ids.add(scene);
    for (const id of cast) ids.add(id);
    return { scene, cast, action: action?.slice(0, 80).toWellFormed() };
  }
  // Use the actual cut, including manual and archived references. Catalog
  // positions stay stable even when its visible episode filter has changed.
  const items = assets.filter((a) => ids.has(a.id));
  const people = new Map(items.filter((a) => a.type === 'look').map((a) => [a.id, a.person]));
  const visits = staging(shots, people);
  const minimum = visits.reduce((sum, { looks }) =>
    sum + Math.max(1, ...Object.values(looks).map((sequence) => sequence.length)), 0);
  return { shots, items, visits, minimum };
}

export function feasibleCounts(counts, lock) {
  if (!lock) return counts;
  const options = counts.filter((n) => n >= lock.minimum);
  if (!options.length)
    throw new Error('保留原场景和换装至少需要 ' + lock.minimum + ' 段，请增加本集时长或调整模型。');
  return options;
}

export async function writeScript({
  context,
  text,
  number,
  synopsis,
  beats,
  previous,
  assets,
  lock,
  targetSeconds,
  maxSeconds,
  minSeconds = 1,
  durations,
  canCombine,
  call,
  report = () => {},
}) {
  const units = sourceUnits(text);
  const options = segmentOptions(targetSeconds, maxSeconds, minSeconds, durations);
  const { choices } = options;
  const counts = feasibleCounts(options.counts, lock);
  const chosen = lock ? lock.items : assets.filter((a) => appearsIn(a, number));
  if (!chosen.some((a) => a.type === 'scene'))
    throw new Error('第 ' + number + ' 集没有关联场景。请在「角色与场景」选择该集，从全剧素材中添加场景。');
  const people = new Map(chosen.filter((a) => a.type === 'look').map((a) => [a.id, a.person]));
  const selection = chosen.map(({ id, label, description, type, person, cues }) => {
    const performance = cues?.filter((v) => v.episodes.includes(number)).map(({ when, detail }) => ({ when, detail }));
    return { id, label, description, type, person, ...(performance?.length ? { performance } : {}) };
  });
  report('第 ' + number + ' 集 · 按剧情安排对白和镜头，单段上限 ' + choices.at(-1) + ' 秒');
  // Very long chapters were already read verbatim during analysis. For the
  // screenplay use the exhaustive chunk synopses plus indexed original anchors.
  const sources = units.map(({ number, text, start, end }) => {
    const beat = beats?.find((b) => b.start >= start && b.start < end);
    return { number, text, ...(beat ? { performance: beat.detail } : {}) };
  });
  const lockedShots = lock?.shots;
  const allowance = 110000 - JSON.stringify({ context, synopsis, previous, selection, lockedShots }).length;
  if (JSON.stringify(sources).length > allowance) {
    const stride = Math.max(1, Math.ceil(sources.length / 300));
    sources.length = 0;
    const chars = Math.floor(Math.max(0, allowance - 12000) / Math.ceil(units.length / stride));
    if (chars < 10) throw new Error('本集资料超过模型上下文，请精简造型或场景描述。');
    for (let at = 0; at < units.length; at += stride) {
      const end = Math.min(units.length, at + stride);
      const anchor = units[at].start;
      const part = text.slice(anchor, Math.min(units[end - 1].end, anchor + chars));
      sources.push({ number: sources.length + 1, text: part.toWellFormed(), through: end });
    }
  }
  const { result, model } = await call('script', {
    ...context,
    number,
    synopsis,
    previous,
    assets: selection,
    ...(lock ? { lockedShots, minimumSegments: counts[0] } : {}),
    sources: sources.map(({ through, ...source }) => source),
    targetSeconds,
    maxSeconds: choices.at(-1),
    minSeconds: choices[0],
    ...(canCombine && choices.length > 1 ? { timedScenes: true, minimumClips: options.counts[0] } : {}),
    ...(durations ? { allowedSeconds: choices, allowedCounts: counts } : {}),
  });
  if (lock) {
    const scenes = new Set(chosen.filter((a) => a.type === 'scene').map((a) => a.id));
    if (result.segments.some((q) => !scenes.has(q.scene) || q.cast.some((id) => !people.has(id)) ||
        new Set(q.cast.map((id) => people.get(id))).size !== q.cast.length) ||
        JSON.stringify(staging(result.segments, people)) !== JSON.stringify(lock.visits))
      throw new Error('新分段改变了原有角色、造型或场景安排，已保留原版。请重试，或在重新分段时允许本集重新选材。');
  }
  const shots = result.segments.map((q) => ({ ...q, cast: distinctCast(q.cast, (id) => people.get(id)) }));
  const times = fitSeconds(shots, targetSeconds, maxSeconds, minSeconds, durations);
  const groups = storyGroups(shots, times, choices, people, canCombine);
  const plan = groups.map(({ start: from, end: to, seconds }, j) => {
    const shot = shots[to - 1];
    const prev = shots[from - 1]?.through ?? 0;
    const first = Math.min(prev, shots[from].through - 1);
    const start = units[first ? (sources[first - 1].through ?? first) : 0].start;
    const end = units[(sources[shot.through - 1].through ?? shot.through) - 1].end;
    return [j, seconds, 0, [], [start, end]];
  });
  const mod = Object.fromEntries(groups.map(({ start, end, timed }, j) => {
    const group = shots.slice(start, end);
    const durations = times.slice(start, end);
    return [j, timed ? combineParts(group.map(toPart), durations) : toPart(combineShots(group, durations))];
  }));
  return { plan, mod, scriptModel: model };
}

export async function writePrompts({
  context,
  shots,
  indices,
  number,
  call,
  report = () => {},
  commit,
  onGroup = () => {},
  parallel,
}) {
  const groups = slices(indices, 4);
  const overview = shots.map((q) => ({
    number: q.number,
    action: q.action,
    opening: q.opening,
    ending: q.ending,
    ...(parallel ? { connection: q.connection, assets: q.assets?.map((a) => a.label) } : {}),
  }));
  for (const window of slices(groups, parallel?.limit || 1)) {
    const tasks = window.map((group) => ({
      kind: 'prompts',
      group,
      label: '第 ' + number + ' 集 · 编写视频提示词 · 第 ' + group.map((i) => shots[i].number).join('、') + ' 段',
      input: { ...context, number, shots: group.map((i) => shots[i]), context: overview },
    }));
    await dispatch(
      tasks,
      async ({ group }, { result, model }) => {
        const items = group.map((i) => result.prompts.find((p) => p.number === shots[i].number));
        const missing = items.findIndex((item) => !item?.prompt);
        if (missing >= 0) throw new Error('缺少第 ' + (group[missing] + 1) + ' 段提示词。');
        for (const [pos, i] of group.entries()) await commit(i, items[pos].prompt, model);
        await onGroup();
      },
      { call, report, parallel },
    );
  }
}
// Initial planning values in seconds, replaced by measurements for each model
// and task family. They are estimates, never reported as completed work.
const defaults = { analyze: 135, unify: 100, organize: 65, script: 85, prompts: 90, image: 60, video: 240, voice: 35 };
export function duration(seconds) {
  let n = Math.max(0, Math.ceil(seconds));
  if (n < 60) return n + ' 秒';
  if (n < 3600) return Math.floor(n / 60) + ' 分' + (n % 60 ? ' ' + (n % 60) + ' 秒' : '');
  return Math.floor(n / 3600) + ' 小时 ' + Math.floor((n % 3600) / 60) + ' 分';
}

export function analysisCounts(groups, cache = {}) {
  let reads = 0,
    merges = 0,
    unified = 0;
  for (let i = 0; i < groups; i++) if (cache['part' + i]) reads++;
  for (const { sections } of reductions(groups)) {
    for (const { key } of sections) {
      merges++;
      if (cache[key]) unified++;
    }
  }
  return { groups, reads, merges, unified };
}

export function analysisProgress(s, project) {
  const groups = batches(s.ids.map((i) => ({ number: i + 1, text: project.chapterText[i] })));
  return analysisCounts(groups.length, s.pending?.cache);
}

export function promptCalls(e) {
  return Math.ceil(
    e.plan.filter((_, j) => {
      const q = e.mod[j];
      return q.stale || (!q.aiPrompt && !q.prompt);
    }).length / 4,
  );
}

export const maxTextConcurrency = 4;
export const maxImageConcurrency = 4;
export function referencePlan(count, limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > maxImageConcurrency) throw new Error('无效的生图并发数。');
  return { counts: { image: count }, waves: { image: Math.ceil(count / limit) } };
}
export function taskPlan(action, s, project, cap, limit = 1, imageCount) {
  if (action === 'episodeImages') return referencePlan(imageCount ?? referenceBatch(s).missing.length, limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > maxTextConcurrency) throw new Error('无效的文字任务并发数。');
  const ep = s.episodes[s.ep];
  if (action === 'extract') {
    const parts = batches(s.ids.map((i) => ({ number: i + 1, text: project.chapterText[i] })));
    const cache = s.pending?.cache || {};
    const { groups, reads, merges, unified } = analysisCounts(parts.length, cache);
    const counts = { analyze: groups - reads, unify: merges - unified };
    const waves = { analyze: 0, unify: 0 };
    for (const { start, end } of readWindows(parts, limit)) {
      if (parts.slice(start, end).some((_, pos) => !cache['part' + (start + pos)])) waves.analyze++;
    }
    for (const { sections } of reductions(groups)) {
      waves.unify += Math.ceil(sections.filter(({ key }) => !cache[key]).length / limit);
    }
    return { before: reads + unified, counts, waves };
  }
  const plans = {
    analyze: { script: 1 },
    prompts: { prompts: ep ? promptCalls(ep) : 0 },
    regen: { prompts: 1 },
    image: { image: 1 },
    clip: { video: 1 },
    voice: { voice: 1 },
    allClips: { video: ep?.plan.filter((_, k) => !ep.use[k]).length || 0 },
  };
  if (action === 'batchRun') {
    const forecast = {};
    const counts = { script: 0, prompts: 0 };
    const waves = { prompts: 0 };
    for (const i of s.arm.length ? s.arm : s.ids) {
      const e = s.episodes[i];
      if (!e.plan.length) {
        counts.script++;
        if (s.withPrompts) {
          const seconds = e.custom ? e.goal : s.bible.chapters[i + 1].seconds;
          forecast[i] = Math.ceil(seconds / cap(e) / 4);
          counts.prompts += forecast[i];
        }
      } else if (s.withPrompts) counts.prompts += promptCalls(e);
      if (s.withPrompts) waves.prompts += Math.ceil((forecast[i] ?? promptCalls(e)) / limit);
    }
    return { counts, forecast, waves, limit };
  }
  if (action === 'prompts')
    return { counts: plans.prompts, waves: { prompts: Math.ceil(plans.prompts.prompts / limit) } };
  return { counts: plans[action] || {} };
}

export function tracker(plan, history = {}, now = () => Date.now()) {
  const started = now();
  const pending = { ...plan.counts };
  const waves = { ...plan.waves };
  let inFlight = 0;
  let active = null,
    completed = plan.before || 0,
    last = 0;
  const mean = (kind) => {
    const values = history[kind] || [];
    return values.length ? values.reduce((a, b) => a + b, 0) / values.length : defaults[kind];
  };
  return {
    history,
    begin(kind, width = 1) {
      active = kind;
      inFlight = width;
      last = now();
    },
    finish(elapsed = (now() - last) / 1000) {
      if (!active) return;
      if (elapsed > 0) history[active] = [...(history[active] || []), elapsed].slice(-8);
      pending[active] = Math.max(0, (pending[active] || 1) - 1);
      completed++;
      if (--inFlight === 0) {
        if (waves[active] > 0) waves[active]--;
        active = null;
      }
    },
    adjust(i, count) {
      if (plan.forecast?.[i] != null) {
        pending.prompts += count - plan.forecast[i];
        if (waves.prompts != null)
          waves.prompts += Math.ceil(count / plan.limit) - Math.ceil(plan.forecast[i] / plan.limit);
        delete plan.forecast[i];
      }
    },
    view() {
      const t = now();
      let expected = 0,
        remaining = 0,
        measured = true;
      for (const [kind, n] of Object.entries(pending)) {
        if (!n) continue;
        expected += mean(kind) * (waves[kind] ?? n);
        remaining += n;
        if (!history[kind]?.length) measured = false;
      }
      const running = active ? (t - last) / 1000 : 0;
      const normal = active ? mean(active) : 0;
      const overdue = !!active && running >= normal;
      const left = active ? Math.max(normal - running, overdue ? Math.max(10, running * 0.2) : 0) : 0;
      const eta = Math.max(0, expected - normal + left);
      return {
        active,
        inFlight,
        remaining,
        measured,
        elapsed: (t - started) / 1000,
        eta,
        until: t + eta * 1000,
        overdue,
        completed,
        total: remaining + completed,
        currentLeft: left,
        running,
      };
    },
  };
}
