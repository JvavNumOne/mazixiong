import { ledgerKinds, conflictingEvidence, readLedger } from './public/story-ledger.js';
import { missingBeats, readBeatEvidence, readChapterOutline, readStoryNotes } from './public/story-continuity.js';
import { readProposals } from './public/evolution-evidence.js';
import { readPlotPlan } from './public/plot-direction.js';
import { libraryTerms } from './public/story-tools.js';
import { readActions, actionSchema, settingsPrompt } from './public/settings-tools.js';

const string = { type: 'string' };
const list = value => ({ type: 'array', items: value });
const schema = properties => ({ type: 'object', required: Object.keys(properties), additionalProperties: false, properties });
const trim = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const strings = (value, limit, length) => Array.isArray(value)
  ? value.slice(0, limit).map(item => trim(item, length)).filter(Boolean) : [];
const beatEvidenceSchema = list(schema({ beat: { type: 'integer' }, quote: string }));
const character = { name: string, role: string, personality: string };
const location = { name: string, detail: string };
const scene = { name: string, place: string, detail: string };
const proposalsSchema = schema({
  characters: list(schema(character)), locations: list(schema(location)), scenes: list(schema(scene)),
});

export const planSchema = schema({
  goal: string, steps: list(string), constraints: list(string), hold: string,
  plotTerms: list(string), plotReason: string,
  closesChapter: { type: 'boolean' }, stopAfterSection: { type: 'boolean' },
});
export const plannerSchema = schema({ ...planSchema.properties, chapterGuide: string, chapterComplete: { type: 'boolean' }, closingReason: string });
export const chapterAssessmentSchema = schema({
  status: { type: 'string', enum: ['complete', 'incomplete', 'uncertain'] },
  reason: string,
});
export const automaticChapterSchema = schema({
  action: { type: 'string', enum: ['current', 'next', 'finish', 'pause'] },
  reason: string, title: string, goal: string, beats: list(string), ending: string,
  cast: list(string), locations: list(string), scenes: list(string), continueScene: { type: 'boolean' }, proposals: proposalsSchema,
  plotPlan: list(schema({ beat: { type: 'integer' }, terms: list(string), reason: string })),
  turn: string, beatEvidence: beatEvidenceSchema, endingEvidence: string,
  reward: string, tempo: { type: 'string', enum: ['brief', 'scene', 'climax'] },
  finale: list(schema({ item: { type: 'integer' }, verdict: { type: 'string', enum: ['shown', 'open', 'missing'] },
    reason: string, quote: string })),
});

export function readAutomaticChapterPlan(value) {
  const action = value?.action;
  const reason = trim(value?.reason, 320);
  if (!automaticChapterSchema.properties.action.enum.includes(action) || !reason) return null;
  if (action === 'finish' || action === 'pause') return { action, reason };
  const title = trim(value.title, 48);
  const outline = readChapterOutline(value);
  if (!title || !outline) return null;
  const proposals = readProposals(value.proposals);
  const picks = (names, proposed, limit) => [...new Set([...strings(names, limit, 48), ...proposed])].slice(0, limit);
  return {
    action, reason, title, ...outline, proposals, plotPlan: readPlotPlan(value.plotPlan).filter(entry => entry.beat <= outline.beats.length),
    cast: picks(value.cast, proposals.characters.map(item => item.name), 10),
    locations: picks(value.locations, [...proposals.locations.map(item => item.name), ...proposals.scenes.map(item => item.place)], 6),
    scenes: picks(value.scenes, proposals.scenes.map(item => item.name), 5),
    continueScene: action === 'next' && value.continueScene === true,
  };
}

export const automaticChapterPrompt = `你是小说的章节编辑。作者已开启自动创作，你负责决定从现有稿子的哪个方向接着写，再把执行用的章节计划交给另一位作者。只输出 JSON，不输出小说正文。
把本章设计成一条行动和后果相扣的因果链。先判断读者期待什么、谁有理由阻止它、主角能凭什么改变局面。情节从选择中长出来。安排有张有弛的节奏，允许安静的日常产生真实后果。不要按模板硬加冲突、金句或悬崖结尾。
tempo 按本章作用选 brief（转场、已见过的手续、次要障碍，仅一至两拍，直接写变化）、scene（正常场面）、climax（承诺兑现、对决、重逢等重要场面，要给选择、结果与反应留篇幅）。同一轮救援、审问或追逐不要拆成多章同构险情。不要按剩余字数倒推障碍数量。
reward 写读者本章真正等到的结果，必须同步写进 beats 或 ending 以便逐项核实。若只推进期待，明确只推进到哪一步，后续答案不提前揭底。没有本章回报可以留空。对照此前的损失、积累和题材。爽文要安排主角凭已挣来的能力、地位或同伴主动改变规则，给对手反应和成果派上用场的空间，避免每次胜利立刻归零。低谷与安静日常可以只写新的选择。重要配角和组织要有自己的进展，久别后先交代经历和动机再作重大托付。
核对关键旧事的起因、手段、参与者、结果，分清原件与副本、失去与重新取得。请在章纲阶段消解冲突，无法同时遵从作者硬性要求和已写事实时才暂停说明。
如有「终局核对清单」，仅在拟 finish 时逐项填写 finale。item 是清单序号，shown 需 quote 逐字引用提供的已写正文证据，open 在 reason 说明为何可以有意留白或无需回收，禁止借留白跳过明确的主线承诺，missing 表示仍缺后果。缺关键戏应接着规划下一章兑现，已写完最后一幕却有冲突则 pause。其他 action 的 finale 留空数组，reward 无内容留空，tempo 默认 scene。
plotPlan 为新章纲的每一拍分配情节词，beat 从 1 对应到本次 beats 的长度。terms 从脑洞词库逐字选一到两个能帮助该行动落地的词，reason 用一句话点明具体的人物、行动与转变。可以留空，尊重作者手选和禁用。结合最近几节已用的手法，把变化落到写法上。正文不出现这些标签。暂停或完结时留空数组。
以已写事实为准，把全书主线、人物的欲望和本章设定连起来。最新章节通常只推进一件会改变人物处境或关系的事。从当下障碍推导人物的决定和后果，避免把上一章的冲突换道具再演一遍。保持时代、人物状态、视角和已经设定的因果。章末落点写具体可观察的动作或结果。已有伏笔只在剧情自然兑现时回收。
action=current：当前章为空或还有必要事件未写。goal 写这一章要完成的事，beats 按顺序列出至多四个尚未写出的事件，ending 写明确的本章收束点。已写出的动作不要重演。
action=next：当前章已有正文且到达了章末，给下一章作计划。若已有空白下一章，保留它的标题和设定。只为下一章做计划，不一次规划后面多章。
action=finish：正文已经兑现全书的主要结局和不可跳过的安排。自然的章末通常应继续计划下一章。若没有全书结局设定，只有正文已有清晰终局才返回 finish。
action=pause：设定冲突导致必须由作者决定，或上一章被标为写完但正文仍缺上一次章计划里明确要求的事件或结尾动作。reason 说清冲突或缺失。普通的剧情选择由你决定。
turn 用一句话写明谁作出关键选择、用上了什么经验、能力或筹码，实际改变了谁的处境。升迁、结盟、权力转移和反派退让要在场上发生，并能追溯到之前完成的事。关键配角也有自己的目标和筹码。避免连续几章换人或换物重演同一种取证、争辩和判罚；必须重复的手续可带过，把场景留给不同的抉择与结果。
有「本章必写事件」时，beatEvidence 只为当前章已经写出的事件填写编号和逐字正文引句。准备 next 或 finish 时，endingEvidence 从当前章结尾逐字引用已经兑现的落点。计划文字不算证据。
先看近期是谁一直在解决问题、场地给了谁优势。跨地域、转行、换阵营或进入新的社会圈时，找出当地掌握关键资源、有独立诉求的人，或会改变行动规则的地点。旧角色自然能承担就沿用，缺少合适的人和地方可以主动创造。别让开篇人物包办所有阶段，也别为了凑数每章加新人。让新人经由自己的决定改变主角的选项，新地点必须影响这场戏的条件。
对照旧人目前的身份、利益与代价，考虑让其改变方法、赢得或失去权力、同盟破裂、阶段退场。暂离者重新登场要有动机、路径与时间，离世者只可在回忆等明确语境出现。给每次成长、退场和关系变化安排可见的因果，写进 beats 或 turn。
cast、locations、scenes 分别填本次计划章节实际需要的人物、地点、场景名，包含新旧条目。沿用旧条目时用原名，已有章以作者设定为准，尊重封闭场景与限制出场人数的要求。全书资料可能经过筛选，切勿把旧人的别名当成新人。
同一场戏可以跨越多章。仅当 action=next、下一章开头确认紧接当前场景的时间、地点和行动，且与作者预设一致时，continueScene 填 true，scenes 首项照写当前场景的完整原名，不另起名或重复提案。转场、时间跳跃、同地另起一场戏、无法确定或其他 action 都填 false。
proposals 只列这章计划首次引入且有后续价值的条目。characters 写 name、role（身份和利益）、personality（一个可见的行为习惯），locations 写 name、detail（行动条件），scenes 写 name、place（准确地名）、detail（在此发生的冲突）。提案要能在本章事件中登场，不能预填未来结果。无新增时三个数组留空。reason 简短说明为什么从这里接。finish 或 pause 时新计划字段留空。`;
export const composerPlanSchema = schema({
  intent: { type: 'string', enum: ['write', 'revise', 'discuss', 'confirm', 'assess', 'settings'] },
  actions: actionSchema,
  target: { type: 'string', enum: ['current_chapter', 'next_chapter', 'ending', 'revision', 'none'] },
  ...planSchema.properties,
  scope: { type: 'string', enum: ['default', 'section', 'chapter'] },
  scopeQuote: string,
  chapterGuide: string,
  reply: string,
  direction: string,
  chapterStatus: chapterAssessmentSchema.properties.status,
});
export const revisionSchema = schema({ note: string, edits: list(schema({ original: string, replacement: string })) });
export const reviewSchema = schema({
  summary: string,
  facts: list(string),
  openThreads: list(string),
  issues: list(schema({ problem: string, evidence: string, suggestion: string })),
  next: planSchema,
  chapterComplete: { type: 'boolean' },
  endingEvidence: string,
  beatEvidence: beatEvidenceSchema,
  storyNotes: list(schema({ kind: { type: 'string', enum: ['state', 'promise', 'turn'] }, detail: string, quote: string })),
  repeatedScene: schema({ problem: string, newQuote: string, earlierQuote: string, suggestion: string }),
  hookChanges: schema({
    newHooks: list(schema({ title: string, note: string, quote: string })),
    payoffs: list(schema({ id: string, quote: string })),
  }),
});

// Only automatic writing needs to extract changes during the existing review.
// Keep the manual review schema and request budget unchanged.
export const automaticReviewSchema = schema({
  ...reviewSchema.properties,
  ledger: list(schema({ kind: { type: 'string', enum: ledgerKinds }, subject: string, detail: string, quote: string })),
  conflict: schema({ problem: string, earlierQuote: string, newQuote: string, suggestion: string }),
  polish: schema({ quote: string, instruction: string }),
  evolution: schema({
    characters: list(schema({ ...character, quote: string })),
    locations: list(schema({ ...location, quote: string })),
    scenes: list(schema({ ...scene, quote: string, active: { type: 'boolean' } })),
    states: list(schema({
      name: string, status: { type: 'string', enum: ['active', 'absent', 'dead'] }, state: string, quote: string,
    })),
    relations: list(schema({ from: string, to: string, label: string, detail: string, quote: string })),
  }),
});

export const evolutionPrompt = `本次审的是候选稿。先对照「跨章事实」核实同一往事的起因、手法、时间、在场人，检查消耗或作废的物品、职权能否继续使用，组织与同伴的成果有无无故归零。确定候选改写旧事实时，conflict 逐字引用其中 earlierQuote 和本节 newQuote（各6至150字），problem 写差异，suggestion 给保留旧事实的修法。也在 issues 报告实际矛盾。回忆、谎言、同名不同物、明确补签重获或叙事视角差异要辨明，勿仅凭词语误判。无冲突留空字符串。
ledger 每节至多三条真正跨章有用的已发生事实，宁缺毋滥。subject 取本节原文中可复用的具体名称或独特短语，2至30字，沿用已有名称，quote 取本节包含该词的唯一连续原句6至150字，detail 96字内写明主体、对象和因果。event 首次发生的关键事件及其具体手段（重述不重记），lost 物品毁弃耗尽、权力撤回或资格失效，restored 有实据的重获，change 世界规则或关系变更，thread 需要持续交代的组织、约定或长线目标，settled 以同一subject标明其确实完结，gain 可持续使用的成果，setback 实质挫败。不要把计划、传闻、假死、假设或未发生的推测写成事实。不得用重述冲掉已经发生的事件。普通事实仍放 storyNotes，具体伏笔按 hookChanges 处理。
一次性承诺和有限资源实际耗尽后，用 lost 沿用当初 gain 的 subject 并写清耗尽什么。仅提出要求、尚未履约时不能提前记为耗尽。
若主角连续牺牲或重演相同解法而毫无新局面，或次要手续挤掉实际回报，优先用 polish 指明可省略的过程和要保留的后果。若开场反复描写同一困境，删去其中一段后读者对局势、人物和解法的理解都不变，就指出该压缩的原句。招式因果、必要线索和改变局势的细节保留。勿将单纯风格建议当作硬冲突。
核对后填写 evolution，按新增正文中实际发生的变化登记。每项 quote 必须逐字引自本节新增正文，取 6 到 200 字的唯一连续原文，足以证明本项变化。仅有提案、章节纲要、听闻、假设、未发生的打算、梦境、回忆、引述或书目参考一律不登记。与既定事实冲突则报 issues，不静默改设定。缺乏证据或没有变化时对应数组留空。
同时做一次文字编辑。若有一处显著削弱成稿的空泛解释、套话、对白同声同气、重复场面或把提纲当正文，polish.quote 引用本节 6 至 160 字唯一的原句，instruction 指出怎样让它通过一个符合人物的动作或潜台词呈现。优先保留有辨识度的细节。普通润色、无实质问题或涉及作者需要作的选择，两项均留空。不要为了润色捏造冲突。
characters 只记本节实际登场、影响后续且本章还没登记的人，含计划外的重要新人、回归的重要旧人。name 用正文准确姓名，role 填正文展现的身份或诉求，personality 只记可观察行为，不确定留空。不要登记路人、泛称、同一个人的别称。locations 只记实际到达或参与行动的重要新地点。scenes 记录真正切换到的场景，name 可概括，place 为正文地名，detail 写现场行动，仅节尾仍处于此处才填 active=true。人物、地点的引句须含原名，场景的引句须含地名。
同一场戏跨章延续时沿用原场景，不因换章或戏内动作变化新增场景。重回已有场景时沿用完整原名。
states 只记会影响后续的成长、身份、处境或去留变化。name 必须出现在引句里，state 用一句话写当前状态及其成因。status=active 表示在场变化或明确回归，absent 表示有交代的阶段退场，dead 仅限确证死亡。暂时没写到不算退场，提及不算回归，重伤或失踪不算死亡。已有离世者不能靠提及恢复活动。
relations 只记因本节事件新建立或实质改变的关系。from、to 用本节中出现的准确姓名，引句必须同时包含两人的名字。沿用原有关系方向，用 label 概括变化后的关系，detail 写清促成转折的决定和后果。同处一室或一次闲谈无须连线。`;

export function readSegmentPlan(value) {
  const goal = trim(value?.goal, 160);
  if (!goal) return null;
  const plan = { goal, steps: strings(value.steps, 3, 160), hold: trim(value.hold, 220) };
  const terms = libraryTerms(value.plotTerms).slice(0, 2);
  if (terms.length) Object.assign(plan, { plotTerms: terms, plotReason: trim(value.plotReason, 140) });
  const constraints = strings(value.constraints, 6, 240);
  if (constraints.length) plan.constraints = constraints;
  if (value.closesChapter === true) plan.closesChapter = true;
  if (value.stopAfterSection === true) plan.stopAfterSection = true;
  return plan;
}

export function readChapterAssessment(value) {
  const reason = trim(value?.reason, 360);
  return reason && chapterAssessmentSchema.properties.status.enum.includes(value.status) ? { status: value.status, reason } : null;
}

export function readComposerPlan(value, message = '') {
  if (value?.intent === 'settings') {
    const actions = readActions(value.actions);
    return actions.length ? { settings: actions } : { discussion: { intent: 'discuss',
      reply: trim(value.reply, 560) || '请再说明要调整哪一项设定。', direction: '' } };
  }
  if (value?.intent === 'write') {
    if (value.target !== 'current_chapter') return null;
    const plan = readSegmentPlan(value);
    if (!plan?.steps.length) return null;
    const scopeQuote = trim(value.scopeQuote, 150);
    const scope = value.scope === 'section' || plan.stopAfterSection ? 'section'
      : value.scope === 'chapter' && scopeQuote && message.includes(scopeQuote) ? 'chapter' : 'default';
    return { plan, scope, chapterGuide: trim(value.chapterGuide, 560) };
  }
  if (value?.intent === 'revise' && ['ending', 'revision'].includes(value.target)) {
    const goal = trim(value.goal, 500);
    return goal ? { revision: { goal, ending: value.target === 'ending' } } : null;
  }
  const reply = trim(value?.reply, 1100);
  if (!reply) return null;
  if (value.intent === 'assess') {
    const assessment = readChapterAssessment({ status: value.chapterStatus, reason: reply });
    return assessment && { assessment };
  }
  if (!['discuss', 'confirm'].includes(value.intent)) return null;
  const direction = trim(value.direction, 320);
  if (value.target === 'current_chapter') return { discussion: { intent: value.intent, reply, direction } };
  return { discussion: { intent: value.intent, reply: direction && !reply.includes(direction) ? `${reply}\n\n${direction}` : reply, direction: '' } };
}

export function readStoryMemory(value) {
  const summary = trim(value?.summary, 1200);
  if (!summary) return null;
  return { summary, facts: strings(value.facts, 8, 160), openThreads: strings(value.openThreads, 6, 160) };
}

export function auditChapterCoverage(outline, recorded, reported, draft, endingQuote, closingPassage = draft) {
  if (!outline) return null;
  const evidence = new Map(recorded.map(item => [item.beat, item]));
  for (const item of readBeatEvidence(reported, outline, draft)) evidence.set(item.beat, item);
  const beatEvidence = [...evidence.values()].sort((left, right) => left.beat - right.beat);
  const ending = trim(endingQuote, 240);
  const endingVerified = ending.length >= 6 && closingPassage.trimEnd().slice(-650).includes(ending);
  return {
    beatEvidence, missing: missingBeats(outline, beatEvidence),
    endingVerified, endingEvidence: endingVerified ? ending : '',
  };
}

export function readSegmentReview(value, mode, authoredEndings = [], closingPassage = '', context = {}) {
  const memory = readStoryMemory(value);
  if (!memory) return null;
  const issues = Array.isArray(value.issues) ? value.issues.slice(0, 4).map(issue => ({
    problem: trim(issue?.problem, 150), evidence: trim(issue?.evidence, 220), suggestion: trim(issue?.suggestion, 160),
  })).filter(issue => issue.problem && issue.evidence) : [];
  if (context.ledger) {
    const conflict = conflictingEvidence(value.conflict, context.ledger, context.segment);
    if (conflict && !issues.some(issue => issue.evidence === conflict.evidence && issue.suggestion)) issues.unshift(conflict);
  }
  const repeated = value.repeatedScene;
  const repeatedNew = trim(repeated?.newQuote, 140);
  const repeatedEarlier = trim(repeated?.earlierQuote, 140);
  const repeatedProblem = trim(repeated?.problem, 150);
  if (issues.length < 4 && repeatedProblem && repeatedNew.length >= 6 && repeatedEarlier.length >= 6
    && context.segment?.includes(repeatedNew) && context.earlierText?.some(text => text.includes(repeatedEarlier))) {
    issues.push({ problem: repeatedProblem, evidence: `本节「${repeatedNew}」／前文「${repeatedEarlier}」`, suggestion: trim(repeated.suggestion, 160) });
  }
  const ending = trim(value.endingEvidence, 240);
  const markedAsEnding = /(?:章末|章尾|本章.{0,12}(?:结尾|结束|收束|最后|收在)|(?:结束|收束)本章)/u;
  const authoredEnding = ending && markedAsEnding.test(ending) && authoredEndings.some(text => text.includes(ending));
  const verifiedClosingPassage = ending.length >= 6 && closingPassage.slice(-650).includes(ending);
  const coverage = auditChapterCoverage(context.outline, context.beatEvidence || [], issues.length ? [] : value.beatEvidence,
    [context.draft, context.segment].filter(Boolean).join('\n'), ending, context.segment || '');
  const chapterComplete = value.chapterComplete === true && issues.length === 0
    && (coverage ? !coverage.missing.length && coverage.endingVerified : authoredEnding || verifiedClosingPassage);
  const next = chapterComplete || (coverage && (!coverage.missing.length || value.chapterComplete === true)) ? null : readSegmentPlan(value.next);
  if (next) delete next.stopAfterSection;
  return {
    ...memory, mode, issues, next, chapterComplete, ...(coverage && { coverage }),
    ...(context.ledger && { ledger: issues.length ? [] : readLedger(value.ledger, context.segment).slice(0, 3) }),
    storyNotes: issues.length ? [] : readStoryNotes(value.storyNotes, context.segment || ''),
  };
}

export function describePlan(plan) {
  const steps = plan.steps.map((step, index) => `${index + 1}. ${step}`);
  return [`本节只推进的目标\n${plan.goal}`, ...steps,
    plan.constraints?.length && `本节必须保留的要求\n${plan.constraints.join('\n')}`, plan.hold && `暂留到之后\n${plan.hold}`,
    plan.closesChapter && '本节要写到本章的自然落点，收束本章后停笔。'].filter(Boolean).join('\n');
}

export function describeMemory(memory) {
  if (!memory) return '';
  const listText = values => values.map(value => `- ${value}`).join('\n');
  return [
    `前面已写正文的摘要\n${memory.summary}`,
    memory.facts.length && `已建立的事实\n${listText(memory.facts)}`,
    memory.openThreads.length && `还没收束的线索\n${listText(memory.openThreads)}`,
  ].filter(Boolean).join('\n\n');
}

export const segmentPlannerPrompt = `你负责规划中文小说下一小节的动作。读完章节设定、全书方向、已写正文和作者最新指令。章节设定是硬约束。先落实当前视角、场景、角色知道什么和作者要推进什么。只规划这一小节，给一个叙事目标，至多三个具体可写的动作，并写明这次还要保留的伏笔或秘密。已有钩子只有当场景自然兑现时才回收，已有后文回收的线索按原有节奏保留；无需每节或每章埋新钩子。不要重写已有正文，不要把后面情节提前发生，不把参考书的故事或角色借进来。若正文截在半句，从现有断句往下安排。不要写正文。
按局面的实际变化切分小节，steps 是紧接正文的同一场面内的步骤。重要的抉择、对抗和后果可分节展开，日常手续、取物、赶路可同节略过。标明本章从简时可在一节内落实两拍和章末。若本章仍有关键戏未写，closesChapter 留 false。
constraints 只记录本节可执行的限制，例如指定台词、视角、场景、具体字句数和禁写内容。chapterGuide 只记录整章仍要遵守的情节走向、限制和预计收束点，不放已经写完的动作、对话中的问题或整段聊天。未要求整章时默认只安排一段的工作量。
有本章必写事件时，先落实序号最前的未完成事件，已核实的以及正文已发生的别再安排。明确行动是谁做、怎样实质改变局面。对照近期的冲突与结果，在重复手续上省笔，把这节留给产生新选择的动作。
未收到新续写指令或作者确认的建议，且本章目标已完成、正文已到自然收束点时，chapterComplete 为 true，closingReason 用一两句说明已写到哪里，goal、steps 和 hold 留空。其余情况 chapterComplete 为 false，closingReason 留空，填写下一小节的 goal、steps、hold。closesChapter 仅在本节计划收束本章时为 true，stopAfterSection 仅在作者明确让写完小节后暂停时为 true。按 JSON 结构返回结果。`;

export const composerPlannerPrompt = `你是中文小说写作台的编辑。先按作者最新一条消息的实际意图决定怎样处理，以下各类互斥。正文、设定、参考资料和此前的对话是背景，只有最新消息能授权改稿或新增正文。
${settingsPrompt}
write：作者明确让你现在起写或续写正文，例如「继续写，让季禾回敲一下」「让季禾回敲一下，再切到巷口」「能帮我接着写一段吗」「就按你刚才的第二种写」。措辞带问号的礼貌请求也可能是明确续写。将本轮的情节方向落实到 goal、steps（至多三步）、hold。指令里引用的角色台词或问句属于正文约束。若续写基于此前讨论，把指代落实为具体情节。如果前一轮没有可识别的备选方案，选择 confirm。
revise：作者让你实际修改现有正文，例如「你改一下这个结尾啊」「把最后一句删掉」「按刚才的建议改这一段」。结尾修改用 target=ending，其余现有段落用 target=revision。goal 写要改哪一处和怎样改，结合前一轮已经讨论清楚的意见；如果作者明确让改结尾却未给细节，收紧结尾并保留原剧情和伏笔。只想知道怎么改，或要先讨论是否要改，用 discuss。
discuss：作者问原因、设定、连续性、写作建议或某种走法是否合适，例如「为什么季禾没有回应」「让他回敲会不会暴露得太早」「接下来怎么写」。在 reply 直接回答，引用或指出正文及设定里的具体依据。讨论下一步时，可以在 direction 附一条可选的续写方向；纯分析、校对或解释不填 direction。
confirm：作者只给了愿望或方向而没有明确要求马上写，例如「下一段想更压抑一点」，或者既要求你先判断又提出随后续写，例如「先看看回敲会不会太早，再给我接着写」。先回答判断或问一个关键问题。已有可执行方案时，将一条具体方向放在 direction，等作者确认；信息不足时留空。
assess：作者只想知道本章是否达到收束点，例如「这段现在能停在这儿了吗」。用 reply 说清依据，chapterStatus 设为 complete、incomplete 或 uncertain。章末保留的伏笔可以成立，全书的主线无需在本章结束。
target 表示写入位置。只有要在当前章的末尾接着写，或 direction 明确是当前章末尾可执行的续写时，才填 current_chapter。下一章开篇填 next_chapter 并选择 discuss，其他填 none。方向属于下一章或修改前文时把建议放在 reply。
仅当作者最新消息明确要求现在把当前章写完、写到本章结尾或写完整章时，scope 填 chapter，scopeQuote 逐字引用这条授权短语。旧消息、剧情对白、引用示例、讨论是否该写完、以及未来计划都不能扩大范围。判断和诉求并存时先处理判断，选择 assess、discuss 或 confirm。明确只写一段、小节或有限句数时 scope 填 section，并设置 stopAfterSection。其余 scope 填 default，沿用作者在界面上的选择，未选整章时只规划一段。除 chapter 外 scopeQuote 留空。
write 的输出是交给正文模型的唯一写作指令。goal 用一句话指定当前小段动作，steps 至少一条、至多三条，把讨论中已确认的指代落实到具体人物或场景。constraints 只提炼影响正文的限制，包括必须保留的原话、句数、视角、人物行为和禁写情节。hold 留下不应揭开的线索。chapterGuide 只写整章仍须遵守的限制及预计落点，省略已落实的动作和原始对话。只有这段确实需要收章时才设 closesChapter。遇到未解决的剧情方向冲突，应先问清，选择 confirm。
用简体中文返回 JSON。write 的 reply、direction 留空。revise 用 goal 提炼修改范围与内容，保留需要逐字匹配的引文，省略改稿正文。其余类型的 goal、steps、constraints、hold、chapterGuide 留空。除 assess 外 chapterStatus 均为 uncertain。`;

export const revisionPrompt = `你是小说编辑，作者已明确要求修改本章已有正文。只编辑用户指定的范围，用 1 到 6 个局部替换完成改稿。保留其余文字、人物事实和伏笔。若改结尾时发现章末混入「写完了」「不必再补」等明显的创作答复，允许清理这些非小说文字；保留和改动以最新修改请求为准。
按 JSON 返回 note 和 edits。每一项 original 必须是从「可修改的原文」中逐字复制的唯一、连续片段，包括准确的标点和换行，不能用省略号代表原文。各片段不能重叠。replacement 是写入原位置的小说正文，删除时置空。不要追加到章末，不要在 replacement 中放反馈、标题或解释。note 用一句话说明已经改了什么。找不到目标或尚缺修改要求时，edits 给空数组，note 说明需要明确哪一段。`;

export const chapterAssessmentPrompt = `你是中文小说编辑，只判断作者当前提供的这一章是否可以收章。结合已写正文以及这一章的人物、场景、情节和自定义设定，区分已经写出的事件、这章必须完成的事、以后揭开的伏笔。全书主线未结束不代表本章未完。判断看具体叙事落点，不用字数衡量。正文里若混入编辑答复或续写说明，将那些文字视为需要清理的附注，不当作故事事件。
按 JSON 返回 status 和 reason。已经完成本章目标并到达自然落点时用 complete，关键事件尚未写到或正文停在半途中用 incomplete，材料不足以判断时用 uncertain。reason 用一到三句简体中文直接回答作者，指出具体已经写到哪里；如果未完，说明本章还缺哪个动作或交代。不写续文、不替作者修改正文。`;

export const segmentReviewerPrompt = `你是中文小说的连续性编辑，核对刚写完且已经显示给作者的这小节。逐项比较意图、前文及全部章节设定，检查当前视角与角色知情范围、称呼和身份、时间地点、关键物件和关系状态、事件顺序与秘密揭晓时机。
只在有实际冲突时报告 issues，每条提供具体问题、可在正文或设定找到的简短证据和局部修正建议。近似姓名不能擅自合并，只有上下文确实出现混淆时才指出。不要修改正文，不要把风格偏好、未完的伏笔或计划未来才发生的事件当成事实错误。证据缺失时少报。
能定位到新增正文时，issues 的 evidence 只填新增正文中连续的 6 至 160 字原句，不加引号或说明，把前文或设定的对照写在 problem 里。无法在新增正文中定位的实际冲突仍应报告，列出已有证据供作者判断。
用 summary 更新早先摘要，只记已写出的事实。facts 记录后续仍需依赖的事实，openThreads 是正文未收束的线索。一次写作目标完成只代表本节完成。若本章尚未结束，chapterComplete 为 false，endingEvidence 留空，next 给出紧接着要推进的一次局面变化，次要动作可合并，勿将同一手续分节。只有下一节需要收住本章时，next.closesChapter 为 true。next.stopAfterSection 固定为 false。按 JSON 结构返回结果，未知的数组可以为空。
有「本章必写事件」时，逐项对照编号。beatEvidence 记录这次确认已经兑现的编号及逐字正文引句，仅提到或只写了一半的不记。章末证据从新增正文末尾逐字引用，须能证明预定收束动作已写出。
storyNotes 每节最多三条，只记以后仍有用的变化。state 记生死、去向、职权、关系、物件归属及变化的原因；promise 记正文里作出的长线承诺、欠账或它的实际兑现；turn 记主要冲突怎样解决、谁赢得或失去什么、新局面是什么。quote 从刚新增的正文逐字引用，detail 写清人物名和结果。只有冲突、解决办法和结果都明显重复、这节因此没有推进时，才填 repeatedScene，同时引用新增和较早正文各一段逐字原句。有意呼应、重提旧事、同一制度的不同后果不算重复。没有这样的场景时字段留空。
hookChanges 用于标记全书要追踪的伏笔，默认两个数组都留空。只有新增正文确实在埋下一件对后文有具体叙事意义的事，而且有足够证据让读者期待后文兑现时，才填 newHooks。普通氛围、短暂未知、随手出现的事物、单纯的章末停顿、复述旧线索、本段已解决的事，都不应标记。不要规定每章要有钩子。note 写后续具体要解释或兑现的事情，避开泛泛的写作建议。payoffs 只在新增正文已经明确回答或兑现一个状态为待回收的既有钩子时填写，复现、暗示和再次提问不算回收。使用全书钩子列表提供的准确 id。两类的 quote 均从新增正文中逐字引用一段至少六个字的、能独立定位的连续原文。发现实际连续性问题时，先报告问题，两个数组都留空。`;
