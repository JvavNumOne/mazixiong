import { plotGroups, plotTerms } from './plots.js';

const vocabulary = new Set(plotTerms);
const list = value => Array.isArray(value) ? value : [];
const text = (value, limit = 140) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const terms = value => [...new Set(list(value).map(term => text(term, 36)).filter(term => vocabulary.has(term)))];
const beatNumber = value => Number.isInteger(value) && value >= 1 && value <= 4 ? value : 0;

// The chapter planner sees every term. Keep recurring section/review prompts
// shorter but cover each genre, including scenes with very little conflict.
const compact = new Set((
  '高燃 氛围铺垫 慢烧 紧张升温 短暂释然 节奏突停 苦中作乐 心照不宣 温柔余温 ' +
  '暗线伏笔 线索递进 误导视线 隐秘约定 象征回收 异常习惯 反转 动机翻转 善意酿祸 假的比真的可信 ' +
  '两难抉择 以退为进 妥协换时间 主动认输 交出筹码 坚持一条底线 迟到的勇气 ' +
  '久别重逢 关系破冰 针锋相对 互相试探 话说一半 沉默作答 公开决裂 临别托付 短暂同盟 信任试炼 ' +
  '以弱胜强 资源耗尽 退路被封 追逐逃亡 谈判破裂 双线交织 群像接力 场景跳切 平行对照 前后镜像 ' +
  '禁忌规则 边界扩张 过境代价 权力真空 门外脚步 雨止风起 集市散场 ' +
  '理想受挫 成长阵痛 野心初现 被迫长大 失去依赖 重拾手艺 ' +
  '语言漏洞 物证优先 交叉验证 谣言溯源 代价兑现 旧约到期 失而复失 盼望落空 ' +
  '慢热心动 假戏成真 并肩沉默 共守秘密 各退一步 关系降温 旧地重游 ' +
  '舆论转向 权位易主 外来者入局 当众立约 余波回响 悬而未决 动作落点 意象复现 前往下一站 尘埃慢落 ' +
  '被梦选中 借来的名字 时间停错地方 代际冲突 职业日常 乡土变迁 市井烟火 平民视角 ' +
  '感官叙事 日常生活流 物件串场 喜剧反差 多视角叙事 ' +
  '开局困境 阶段目标 资源交换 技能兑现 隐藏底牌 日常蓄力 成长试炼 进阶代价 阵营博弈 职业分工 因果约束'
).split(' '));

export function plotMenu(short = false) {
  return plotGroups.map(group => {
    const words = short ? group.terms.filter(term => compact.has(term)) : group.terms;
    return group.name + '　' + words.join('、');
  }).join('\n');
}

export function readPlotPlan(value) {
  const beats = new Map();
  for (const entry of list(value).slice(0, 12)) {
    const beat = beatNumber(entry?.beat);
    if (!beat || beats.has(beat)) continue;
    const selected = terms(entry.terms).slice(0, 2);
    if (selected.length) beats.set(beat, { beat, terms: selected, reason: text(entry.reason) });
  }
  return [...beats.values()].sort((a, b) => a.beat - b.beat);
}

// Optional fallback for old outlines and models that omitted their tags.
// A concrete action can suggest a technique. No genre or section-number
// rotation is allowed to invent events, e.g. a betrayal or a relationship.
const clues = [
  [/重逢|久别.{0,6}(见面|再见|相见)/u, '久别重逢'],
  [/试探|旁敲侧击|探口风/u, '互相试探'],
  [/争执|当面质问|当场对质/u, '针锋相对'],
  [/妥协|各让一步/u, '各退一步'],
  [/抉择|只能选|只能救|二选一/u, '两难抉择'],
  [/结盟|暂时联手|暂时合作/u, '短暂同盟'],
  [/线索|追查|循迹/u, '线索递进'],
  [/证物|核对物证/u, '物证优先'],
  [/追逐|追兵|逃亡|逃命/u, '追逐逃亡'],
  [/暗恋|心动/u, '慢热心动'],
  [/迁居|启程|赶路|动身前往/u, '前往下一站'],
  [/摆摊|赶集|菜市|早市|街坊/u, '市井烟火'],
  [/生火做饭|洗衣做饭|家常/u, '日常生活流'],
  [/铃声|脚步声|风声|气味|触感/u, '感官叙事'],
];

function selection(chapter, auto, reason, beat) {
  const blocked = new Set(terms(chapter.blockedPlots));
  const manual = terms(chapter.plots).filter(term => !blocked.has(term));
  const picked = terms(auto).filter(term => !blocked.has(term) && !manual.includes(term))
    .slice(0, Math.min(2, Math.max(0, 12 - manual.length)));
  const note = text(reason);
  const explain = picked.length && ![...blocked].some(term => note.includes(term)) ? note : '';
  return { manual, auto: picked, plots: [...manual, ...picked], reason: explain, beat: beatNumber(beat) };
}

export function choosePlots(chapter, { outline, beatEvidence, section, plan, query, context, previous } = {}) {
  // One beat may span several sections. Only verified completion advances it.
  const beats = list(outline?.beats ?? chapter.autoOutline?.beats).slice(0, 4);
  const done = new Set(list(beatEvidence).map(entry => entry?.beat));
  const beat = beats.findIndex((_, index) => !done.has(index + 1)) + 1;
  const planByBeat = readPlotPlan(chapter.autoOutline?.plotPlan ?? outline?.plotPlan);
  const planned = planByBeat.find(item => item.beat === beat);
  const recent = [...validPlotHistory(previous), ...validPlotHistory(chapter)].slice(-4).reverse();
  const manual = selection(chapter, [], '', beat);
  const excluded = new Set([...manual.plots, ...terms(chapter.blockedPlots)]);
  const aim = text(plan?.goal, 160) || text(beats[beat - 1], 180) || text(outline?.goal, 200);
  const action = [aim, ...list(plan?.steps).slice(0, 3).map(step => text(step, 160))].join(' ');
  const direction = text(query, 2500);
  const choices = new Map();
  function propose(term, weight, reason = '') {
    if (!vocabulary.has(term) || excluded.has(term)) return;
    const pick = choices.get(term);
    if (!pick) choices.set(term, { term, score: weight, reason });
    else {
      pick.score += weight;
      pick.reason ||= reason;
    }
  }
  for (const term of terms(plan?.plotTerms).slice(0, 2)) propose(term, 6, text(plan.plotReason));
  for (const term of planned?.terms || []) propose(term, 5, planned.reason);
  const negative = /(?:不要|不想|不能|(?<!久|临|告|分|特)别|禁止|避免|拒绝(?!继承|同情)|暂不|不再|切勿|不用|不得)(?:(?!改为|改成|换成|只写|而是|请|但)[^，。！？；\n]){0,16}/gu;
  const omissions = [...(direction + '\n' + action).matchAll(negative)].map(m => m[0]);
  for (const term of plotTerms) {
    if (omissions.some(item => item.includes(term))) {
      choices.delete(term);
      excluded.add(term);
      continue;
    }
    const position = direction.indexOf(term);
    if (position >= 0) propose(term, 12 + 1 / (position + 1));
    if (action.includes(term)) propose(term, 8);
  }
  const ranked = () => [...choices.values()].map(item => {
    const age = recent.findIndex(entry => terms(entry.auto ?? entry.plots).includes(item.term));
    return { ...item, score: item.score - ([6, 4, 2, 1][age] || 0) };
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score).slice(0, 2);

  // A fresh suggestion wins over a recent one. A deliberate recurrence
  // supported by both planners or by the author's instruction can still win.
  let picks = ranked();
  if (!picks.length) {
    choices.clear();
    const source = (action + '\n' + direction).replace(negative, '');
    for (const [pattern, term] of clues) if (pattern.test(source)) propose(term, 3);
    if (!choices.size && aim && (plan?.closesChapter || (beats.length && !beat))) propose('动作落点', 3);
    if (!choices.size && section === 1 && !chapter.plotHistory?.length && /开篇|铺垫|交代环境/u.test(source)) propose('氛围铺垫', 3);
    // A scene name can be a library term. It should never be treated as a
    // standing request to repeat the same technique throughout the chapter.
    const background = text(context, 2500).replace(negative, '');
    if (!choices.size && background) {
      for (const term of plotTerms) if (background.includes(term)) propose(term, 1);
    }
    picks = ranked();
  }
  const explanation = picks.find(item => item.reason)?.reason || aim || direction;
  return selection(chapter, picks.map(item => item.term), explanation, beat);
}

// Anchor to the whole saved passage, not just its opening quote. A writer
// editing the last sentence should not see stale guidance for the new ending.
function digest(passage) {
  let hash = 2166136261;
  for (let i = 0; i < passage.length; i++) hash = Math.imul(hash ^ passage.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(36);
}

export function validPlotHistory(chapter) {
  const entries = list(chapter?.plotHistory).filter(entry => entry && typeof entry === 'object');
  const body = chapter?.body;
  // Worker planning contexts carry only the pre-validated recent choices.
  if (typeof body !== 'string') return entries;
  return entries.filter(({ start, end, digest: saved }) => Number.isInteger(start) && Number.isInteger(end)
    && start >= 0 && end > start && end <= body.length && saved === digest(body.slice(start, end)));
}

export function savePlots(chapter, choice, { start, end, goal, section }) {
  if (!choice || typeof chapter.body !== 'string' || !Number.isInteger(start) ||
      start < 0 || end !== chapter.body.length || end <= start) return;
  const passage = chapter.body.slice(start, end);
  if (!passage.trim()) return;
  const selected = selection(chapter, choice.auto, choice.reason, choice.beat);
  const record = {
    ...selected, section: Number.isInteger(section) && section > 0 ? section : 1,
    goal: text(goal, 160), start, end, quote: passage.slice(0, 45).replace(/[\uD800-\uDBFF]$/u, ''), digest: digest(passage),
  };
  chapter.plotDirection = selected;
  chapter.plotHistory = [...validPlotHistory(chapter).filter(item => item.end <= start).slice(-95), record];
  return selected;
}

export function displayPlots(chapter) {
  const latest = validPlotHistory(chapter).at(-1);
  return latest && latest.end === chapter.body?.length
    ? selection(chapter, latest.auto, latest.reason, latest.beat)
    : selection(chapter, [], '', 0);
}
