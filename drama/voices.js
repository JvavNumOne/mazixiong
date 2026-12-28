import { usesVideo } from './vod.js';
import { sectionTimes } from './adaptation.js';
// Character names survive changes of costume and the resulting renumbering of assets.
// An ambiguous alias must never select another actor's voice.
export function roleName(s, speaker) {
  const name = String(speaker ?? '').trim();
  if (!name || /^(?:旁白|画外音|独白|解说|内心独白|旁白音)$/u.test(name)) return '';
  const people = s.bible?.characters || [];
  const direct = people.filter((p) => p.name === name);
  const found = direct.length ? direct : people.filter((p) => Array.isArray(p.aliases) && p.aliases.includes(name));
  return found.length === 1 ? found[0].name : null;
}
export function voiceFor(s, name) {
  return s.voiceBank?.find((v) => v.name === name);
}
// A period is the catalog's stable look key within a character. Flat shot
// indices change when the catalog is rebuilt and must not be persisted here.
export function validVoicePeriod(s, name, period) {
  if (period === undefined) return true;
  const looks = s.bible?.characters.find((person) => person.name === name)?.looks;
  return typeof period === 'string' && !!period.trim() && looks?.filter((v) => v.period === period).length === 1;
}
export function voiceSelection(entry, period) {
  const override = entry?.periods?.find((v) => v.period === period)?.active;
  const active = override ?? entry?.active ?? -1;
  return { override, active, version: entry?.versions[active] };
}
// -1 explicitly omits the sample. Removing an override restores inheritance,
// including future changes to the character's default.
export function selectVoice(entry, active, period) {
  if (active !== undefined && (!Number.isInteger(active) || (active !== -1 && !entry.versions[active])))
    throw new Error('请选择已有的样音版本。');
  if (period === undefined) {
    entry.active = active ?? -1;
    return;
  }
  const rest = (entry.periods || []).filter((v) => v.period !== period);
  if (active !== undefined) rest.push({ period, active });
  if (rest.length) entry.periods = rest;
  else delete entry.periods;
}
export function bindVoice(s, name, sample, period) {
  if (!validVoicePeriod(s, name, period)) throw new Error('时期与造型已变化，请重新选择。');
  let entry = voiceFor(s, name);
  if (!entry) {
    entry = { name, versions: [], active: -1 };
    (s.voiceBank ??= []).push(entry);
  }
  entry.versions.push(sample);
  selectVoice(entry, entry.versions.length - 1, period);
}
// Match the primary look before the supporting cast, just like shotAssets.
// Speakers without a pictured look (e.g. an offscreen reply) use the default.
export function speakerLook(s, shot, name) {
  let first = 0;
  for (const person of s.bible?.characters || []) {
    const looks = person.looks || [];
    if (person.name === name) {
      const id = [shot.look, ...(shot.others || [])].find((i) => Number.isInteger(i) && looks[i - first]);
      if (id === undefined) return;
      const period = looks[id - first].period;
      return { id, period: looks.filter((v) => v.period === period).length === 1 ? period : undefined };
    }
    first += looks.length;
  }
}
export function voiceSupport(p) {
  return (
    p?.provider === 'tencent' &&
    ((p.model === 'Vidu' && p.version === 'q4-preview') || usesVideo(p)) &&
    p.mode === 'reference' &&
    p.audio !== 'Disabled'
  );
}
export function voiceError(p, refs) {
  if (!refs?.length) return '';
  if (!voiceSupport(p))
    return '已绑定角色音色，请选择 Vidu q4-preview 多图参考或海螺 H3 续拍并开启原声，或停用对应音色';
  if (refs.length > 3) return '本段超过 3 条参考音频，请拆分对白或停用部分角色音色';
  if (refs.some((r) => !r.file?.filename?.endsWith('.mp3'))) return '角色样音无效，请重新绑定';
  if (usesVideo(p) && (refs.some((r) => !(r.seconds >= 2)) || refs.reduce((sum, r) => sum + r.seconds + 0.08, 0) > 15))
    return '海螺 H3 样音每条至少 2 秒，含编码余量合计最多 15 秒，请缩短样音或拆分对白';
  return '';
}
export function voicePlan(s, shot, p) {
  const refs = [],
    missing = [],
    speakers = [];
  if (shot?.sections?.length) {
    for (const { part, start, end, line } of sectionTimes(shot)) {
      const dialogue = shot.dialogue.slice(line, line + part.lineCount);
      const plan = voicePlan(s, { ...part, dialogue }, p);
      for (const name of plan.speakers) if (!speakers.includes(name)) speakers.push(name);
      for (const name of plan.missing) if (!missing.includes(name)) missing.push(name);
      for (const sample of plan.refs) {
        const at = start + '–' + end + '秒';
        const prior = refs.find((r) => r.name === sample.name && r.version === sample.version);
        if (prior) prior.times.push(at);
        else refs.push({ ...sample, times: [at] });
      }
    }
    return { refs, missing, speakers, error: voiceError(p, refs) };
  }
  for (const line of shot?.dialogue || []) {
    const name = roleName(s, line.speaker);
    if (name === null) {
      const label = String(line.speaker).trim();
      if (!missing.includes(label)) missing.push(label);
      continue;
    }
    if (!name || speakers.includes(name)) continue;
    speakers.push(name);
    const entry = voiceFor(s, name);
    const period = entry?.periods?.length ? speakerLook(s, shot, name)?.period : undefined;
    const { version, active } = voiceSelection(entry, period);
    if (!version) missing.push(name);
    else
      refs.push({
        name,
        file: version.file,
        version: active + 1,
        ...(usesVideo(p) ? { seconds: version.seconds } : {}),
      });
  }
  return { refs, missing, speakers, error: voiceError(p, refs) };
}
export function voiceNote({ refs, missing }) {
  const live = refs.map(({ name, version }, i) => '音频' + (i + 1) + ' ' + name + ' V' + version);
  if (missing.length) live.push('未绑定 · ' + missing.join('、'));
  return live.join('  /  ') || '无角色对白';
}
export function voiceInstruction(voices, files, dialogue) {
  if (!voices?.length) return '';
  const links = voices.map(({ name, times }, i) => {
    if (times) return times.join('、') + '的' + name + '仅参考音频' + (i + 1) + '的音色';
    const k = files.findIndex((f) => f.name === name);
    return (k >= 0 ? '图' + (k + 1) + '中的' : '') + name + '仅参考音频' + (i + 1) + '的音色';
  });
  const lines = dialogue?.filter((l) => l.line?.trim()).map((l) => l.speaker + '：「' + l.line.trim() + '」');
  return [
    '原声对白，按角色分别发声。' + links.join('。') + '。只参考嗓音，不复述样音，不模仿背景音。',
    lines?.length ? '本段台词（只说一次，按顺序）' + lines.join(' ') : '',
  ]
    .join('\n')
    .trim();
}
export function voiceCost(text) {
  const units = [...text.trim()].reduce((n, c) => n + (/\p{Script=Han}/u.test(c) ? 2 : 1), 0);
  return '试听约 ¥' + ((units * 0.175) / 500).toFixed(3) + ' · 按 ¥0.175 / 500 计费字符估算';
}
