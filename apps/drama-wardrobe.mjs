// Stage a new wardrobe only after every chapter, reference and old look
// is accounted for. The caller controls the project revision at commit.
import { seriesAssets, distinctCast } from '../public/drama/adaptation.js';
import { catalogSnapshot, catalogStamp, catalogShot } from '../public/drama/production.js';

function ensure(value) {
  if (!value) throw new Error('造型编号、原文或已编辑的素材有变化，已保留原项目。');
}
const ordered = (ids) => [...new Set(ids)].sort((a, b) => a - b);
export async function restyle(source, { looks, cues, merges, chapters }) {
  const s = structuredClone(source);
  const before = catalogSnapshot(s),
    assets = seriesAssets(s.bible);
  const count = assets.filter((a) => a.type === 'look').length;
  const owners = (ids) => new Set(ids.map((id) => assets[id - 1]?.person));
  const exhaustive = (ids) => ids.length === count && ordered(ids).every((v, i) => v === i + 1);
  ensure(exhaustive(looks.flatMap((v) => v.ids)) && exhaustive(cues.map((v) => v.id)));
  ensure(looks.every((v) => owners(v.ids).size === 1 && v.period.trim() && v.description.trim()));
  const groups = new Map(looks.map((v) => [v.ids[0], structuredClone(v)]));
  const used = new Set();
  for (const { ids, reason } of merges) {
    ensure(ids.length >= 2 && owners(ids).size === 1);
    for (const id of ids) {
      ensure(!used.has(id) && groups.has(id));
      used.add(id);
    }
    const keep = groups.get(ids[0]);
    keep.reason = reason;
    for (const id of ids.slice(1)) {
      keep.ids.push(...groups.get(id).ids);
      groups.delete(id);
    }
  }
  const changes = [],
    remap = [],
    selected = [];
  const byChapter = new Map(chapters.map((v) => [v.number, v.beats]));
  const details = new Map(cues.map((v) => [v.id, v.detail.trim()]));
  const forPerson = s.bible.characters.map(() => []);
  for (const group of groups.values()) forPerson[assets[group.ids[0] - 1].person].push(group);
  for (const [person, variants] of forPerson.entries()) {
    s.bible.characters[person].looks = variants
      .sort((a, b) => Math.min(...a.ids) - Math.min(...b.ids))
      .map(({ ids, period, description, reason }) => {
        const dynamic = [];
        const episodes = ordered(ids.flatMap((id) => assets[id - 1].episodes));
        for (const id of ordered(ids)) {
          const i = id - 1,
            v = assets[i];
          ensure(
            !v.archived &&
              !v.assigned?.length &&
              !s.images[i]?.length &&
              !s.refs[i] &&
              !s.priorAssets?.[i] &&
              v.description === s.descriptions[i],
          );
          remap[i] = selected.length;
          const detail = details.get(id);
          if (!detail || /^(无|未出镜|仅提及)[。.]?$/u.test(detail)) continue;
          // Old descriptions span several days. Never inject a different episode's
          // injury, prop or reveal when the original has a localized beat.
          for (const ep of v.episodes) {
            const timed = byChapter.get(ep)?.filter((b) => b.detail.includes(v.name));
            if (v.episodes.length > 1 && timed?.length) {
              for (const b of timed)
                dynamic.push({
                  episodes: [ep],
                  when: '原文第 ' + (b.start + 1) + '–' + b.end + ' 字',
                  detail: b.detail,
                });
            } else {
              const parts = detail
                .split(/(?=第\s*\d+\s*集)/u)
                .filter((part) => !/^第\s*\d+\s*集/u.test(part) || Number(part.match(/\d+/u)[0]) === ep);
              if (parts.length) dynamic.push({ episodes: [ep], when: v.period, detail: parts.join('') });
            }
          }
        }
        selected.push(ids[0] - 1);
        if (ids.length > 1)
          changes.push({
            type: '造型',
            canonical: s.bible.characters[person].name + ' · ' + period,
            names: ids.map((id) => assets[id - 1].label),
            episodes,
            reason: reason || '同一人物同套服装，表演与临时状态由对应分镜呈现。',
          });
        return {
          period,
          description,
          episodes,
          portrait: true,
          cues: [...new Map(dynamic.map((v) => [JSON.stringify(v), v])).values()],
        };
      });
  }
  for (let i = count; i < assets.length; i++) {
    remap[i] = selected.length;
    selected.push(i);
  }
  const map = (id) => {
    if (id == null || id === -1) return id;
    ensure(Number.isInteger(remap[id]));
    return remap[id];
  };
  const after = seriesAssets(s.bible);
  for (const [i, k, v, version] of before.refs) {
    const [look, ...others] = distinctCast([map(v.look), ...(v.others || []).map(map)], (id) => after[id]?.person);
    const q = catalogShot(s, i, k, version);
    Object.assign(q, { look, others, scene: map(v.scene) });
    if (q.aiPrompt) q.stale = true;
  }
  for (const key of ['images', 'refs', 'descriptions'])
    s[key] = selected.map((old, i) => (key === 'descriptions' && old < count ? after[i].description : s[key][old]));
  s.priorAssets = Object.fromEntries(Object.entries(s.priorAssets || {}).map(([i, v]) => [map(+i), v]));
  s.asset = map(s.asset);
  ensure(chapters.length === s.ids.length && new Set(chapters.map((v) => v.number)).size === s.ids.length);
  for (const { number, synopsis, beats, costumes } of chapters) {
    ensure(
      s.ids.includes(number - 1) &&
        synopsis.trim() &&
        beats.length &&
        beats.every((b, i) => b.start === (beats[i - 1]?.end ?? 0) && b.start < b.end && b.detail.trim()),
    );
    Object.assign(s.bible.chapters[number], { synopsis, beats, costumes });
  }
  s.organization = {
    history: source.organization?.changes || [],
    before,
    selection: source.asset,
    changes,
    stamp: await catalogStamp(s),
  };
  return { state: s, remap };
}
