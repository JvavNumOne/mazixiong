import { referenceBatch, shotAssets, referenceVersion, visibleReference } from './adaptation.js';
import { assetsInUse, bindImage, scriptVersions } from './production.js';

// This inventory is deliberately separate from referenceBatch: an old picture
// must remain discoverable without adding that outfit to a video or a paid job.
export function episodeLibrary(s, list = assetsInUse(s, s.ep + 1)) {
  const { items, missing, scripted } = referenceBatch(s, list);
  const current = new Set(items.map((v) => v.id));
  const related = new Set(current);
  for (const cut of scriptVersions(s.episodes[s.ep])) {
    cut.plan.forEach((_, j) => {
      const shot = cut.mod[j];
      if (shot) for (const id of shotAssets(shot, list)) related.add(id + 1);
    });
  }
  const groups = [];
  for (const item of list) {
    const files = s.images[item.id - 1] || [];
    if (!files.length) continue;
    const inEpisode = related.has(item.id) || item.episodes.includes(s.ep + 1) ||
      item.assigned?.includes(s.ep + 1) || files.some((f) => f.referenceEpisode === s.ep);
    if (!inEpisode) continue;
    const selected = referenceVersion(files, s.ep, s);
    const pictures = [];
    for (let i = files.length - 1; i >= 0; i--) {
      const file = files[i];
      if (i + 1 !== selected && !visibleReference(file, s.ep)) continue;
      pictures.push({ item, file, version: i + 1, current: current.has(item.id) && i + 1 === selected });
    }
    if (pictures.length) groups.push({ item, pictures, linked: current.has(item.id) });
  }
  // Keep episode-specific pictures from an older breakdown on the episode
  // shelf. When a renamed slot already points to the same file, show it once.
  // Do not add archived material to the cast or the image generation queue.
  const reused = new Set();
  const key = (file, label, version) => JSON.stringify([file.filename, label, version]);
  for (const { linked, pictures } of groups) {
    const { file } = pictures[0];
    if (linked && file.reusedFrom)
      reused.add(key(file, file.reusedFrom.label, file.reusedFrom.version));
  }
  const retained = [];
  for (const group of groups) {
    const { item, pictures, linked } = group;
    const { file, version } = pictures[0];
    group.reused = !linked && reused.has(key(file, item.label, version));
    if (!linked && !group.reused && item.archived && file.referenceEpisode === s.ep)
      retained.push(item);
  }
  groups.sort((a, b) => Number(a.linked || a.reused) - Number(b.linked || b.reused));
  const looks = groups.filter(({ item }) => item.type === 'look').length;
  const missingLooks = missing.filter((v) => v.type === 'look').length;
  return {
    groups, missing, scripted, retained, unused: groups.filter((g) => !g.linked && !g.reused).length,
    looks, scenes: groups.length - looks, missingLooks, missingScenes: missing.length - missingLooks,
  };
}

// Check every mapping against the current episode before appending any version.
// Never promote a recovered reference to a new default for the whole series.
export function reuseEpisodePictures(s, episode, choices) {
  if (s.ep !== episode || !choices.length) throw new Error('请重新选择本集素材。');
  const { groups, missing } = episodeLibrary(s);
  const targets = new Map(missing.map((item) => [item.id, item]));
  const sources = new Map(groups.map(({ item, pictures }) => [item.id, pictures]));
  for (const { item, file, version, target } of choices) {
    const match = sources.get(item.id)?.find((v) => v.version === version);
    if (!match || file !== match.file || targets.get(target)?.type !== match.item.type)
      throw new Error('素材或分镜已变动，请重新核对后再关联。');
    targets.delete(target);
  }
  for (const { item, file, version, target } of choices) {
    bindImage(s, target - 1, { ...file, reusedFrom: { label: item.label, version } }, episode);
  }
}
