// Pure, deterministic excerpts for the static cinema demo. No model or storage.
const model = '本地模板示例 · 原文摘录';
const clip = (value, limit) => Array.from(value.trim()).slice(0, limit).join('');
const sample = (items, count) => items.length <= count ? items :
  Array.from({ length: count }, (_, i) => items[Math.round(i * (items.length - 1) / (count - 1))]);

function read({ number, text }) {
  // Keep literal, contiguous evidence so the reader can jump back to the text.
  const lines = text.match(/[^。！？!?\r\n]+[。！？!?]*[」』”’]*/gu) || [];
  const candidates = lines.map(s => s.trim()).filter(s => s.length >= 8);
  const extracts = sample(candidates.length ? candidates : [text.trim()], 5);
  const facts = extracts.map((line, i) => ({
    type: '事件', name: '原文摘录 ' + (i + 1), detail: clip(line, 60), quote: clip(line, 30),
  }));
  return { number, facts, synopsis: sample(facts, 3).map(f => f.detail).join(' … ') };
}

function references(sections) {
  return sections.flatMap(s => s.highlights || [{
    number: s.number, detail: (s.title ? s.title + ' · ' : '') + s.synopsis,
  }]);
}

function summary({ sections }) {
  const highlights = sample(references(sections), 12).map(({ number, detail }) =>
    ({ number, detail: clip(detail, 58) }));
  return {
    summary: '【本地模板示例】按章节顺序抽取的原文片段\n' +
      highlights.map(h => '第 ' + h.number + ' 章　' + h.detail).join('\n'),
    highlights,
  };
}

// Divide ordered references by position, preserving gaps in chapter numbers.
function segment(rows, i, count) {
  const start = Math.floor(i * rows.length / count);
  return rows.slice(start, Math.max(start + 1, Math.floor((i + 1) * rows.length / count)));
}
const caption = ({ detail }) => {
  // Volume and story titles may themselves be separated by a middle dot.
  const end = detail.lastIndexOf(' · ');
  return clip(end > 0 ? detail.slice(0, end) : detail, 28);
};
const snippets = rows => sample(rows, 3).map(r => clip(r.detail, 68)).join(' … ');
const share = (total, i, count) => Math.round(total * (i + 1) / count) - Math.round(total * i / count);

function outline({ sections, title, targetSeconds, requirements }) {
  const rows = references(sections);
  const count = Math.min(rows.length, 9);
  const beats = Array.from({ length: count }, (_, i) => {
    const part = segment(rows, i, count);
    const keep = !i || i === count - 1;
    return {
      title: caption(part[0]), summary: snippets(part), endChapter: part.at(-1).number,
      action: keep ? 'keep' : 'compress', seconds: share(targetSeconds, i, count),
      reason: keep ? '模板保留首尾，便于对照原作。' : '模板压缩中段，可改为保留或删减。',
      dependsOn: [], mergeInto: 0, repair: '调整后请核对相邻段落的衔接。',
    };
  });
  return {
    detectedForm: requirements.form && requirements.form !== 'auto' ? requirements.form : 'novel',
    protagonist: (title || '原文') + ' · 顺叙视角',
    goal: '本地模板示例，按原文顺序分为 ' + count + ' 段。可逐段调整取舍和片长。',
    conflict: '对照开篇与中段，找出推动故事的变化。开篇摘录：' + clip(rows[0].detail, 60),
    stakes: '从中段核对人物的选择和后果。中段摘录：' + clip(rows[Math.floor(rows.length / 2)].detail, 60),
    arc: sample(rows, 3).map(caption).join(' → '),
    ending: '末章取材：' + clip(rows.at(-1).detail, 75), beats,
  };
}

function plans({ sections, targetSeconds, title, adaptation }) {
  const rows = references(sections);
  const required = new Set(adaptation?.requiredChapters || []);
  const dropped = adaptation?.beats.filter(b => b.action === 'drop').map(b => b.number);
  return { plans: ['三幕均衡', '中段展开'].map((name, index) => {
    const weights = index ? [1, 2, 1] : [1, 1, 1];
    const acts = ['开篇', '发展', '收束'].map((label, i) => {
      const part = segment(rows, i, 3);
      // Include locked sources even when the act is sampled from a long book.
      const keep = new Set([...sample(part, 10), ...part.filter(r => required.has(r.number))]);
      return {
        title: label + ' · ' + caption(part[0]), summary: snippets(part),
        chapters: part.filter(r => keep.has(r)).map(r => r.number),
        seconds: targetSeconds * weights[i] / (index ? 4 : 3),
      };
    });
    return {
      title: (title || '原文') + ' · ' + name,
      logline: '本地模板示例 · ' + acts.map(act => act.title).join(' → '),
      theme: index ? '用一半片长展开中段。' : '开篇、发展和收束各占三分之一。',
      keep: '自「' + caption(rows[0]) + '」至「' + caption(rows.at(-1)) + '」顺序取材。',
      merge: '相邻章节按顺序归入三幕，长篇仅抽取代表片段。',
      cut: dropped?.length ? '按取舍表略去第 ' + dropped.join('、') + ' 段。' : '未另行删段，可在取舍表修改。',
      ending: clip(rows.at(-1).detail, 80), acts,
    };
  }) };
}

function scenes({ act, numbers, plan, sources, targetSeconds }) {
  const duration = item => Math.max(1, Math.round(item.seconds / 90));
  const count = duration(plan.acts[act - 1]);
  const start = plan.acts.slice(0, act - 1).reduce((n, item) => n + duration(item), 1);
  const lines = sources.flatMap(source => (source.facts?.length ? source.facts : [{ detail: source.synopsis }])
    .map(fact => ({ source, text: fact.detail })));
  return { scenes: numbers.map((number, i) => {
    const part = segment(lines, number - start, count);
    const { source, text } = part[0];
    const last = part.at(-1);
    return {
      number, seconds: share(targetSeconds, i, numbers.length),
      title: '摘录 · ' + clip(text, 15), location: '待勘景 · ' + (source.title || '第 ' + source.number + ' 章'),
      characters: [], chapters: [...new Set(sample(part, 3).map(p => p.source.number))],
      summary: '【本地分场模板】' + sample(part, 3).map(p => p.text).join(' … '),
      opening: '画面提示 · ' + text, ending: '收镜提示 · ' + last.text,
      transition: number - start + 1 === count ? '淡出收幕' : '保留环境声，切至下一场',
      dependsOn: [], risk: '删场前请核对第 ' + source.number + ' 章的原文摘录是否仍有保留。',
    };
  }) };
}

export async function localCinema(kind, input) {
  if (kind === 'cinemaRead') return { model, result: { chapters: input.chapters.map(read) } };
  if (kind === 'cinemaSummary') return { model, result: summary(input) };
  if (kind === 'cinemaOutline') return { model, result: outline(input) };
  if (kind === 'cinemaPlans') return { model, result: plans(input) };
  if (kind === 'cinemaScenes') return { model, result: scenes(input) };
  throw new Error('体验版暂不支持此步骤。');
}
