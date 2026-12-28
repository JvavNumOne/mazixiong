// Shared by the browser and the film worker. Only editable choices travel
// back to the server. Sources, reasons and dependencies belong to the outline.
export const actionLabels = Object.freeze({
  keep: '保留', compress: '压缩', merge: '合并', drop: '删减', rewrite: '重构',
});

const record = value => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const allowed = (value, keys) => record(value) && Object.keys(value).every(k => keys.includes(k));
const checks = {
  action: value => typeof value === 'string' && Object.hasOwn(actionLabels, value),
  locked: value => typeof value === 'boolean',
  seconds: value => Number.isInteger(value) && value > 0 && value <= 14400,
  mergeInto: value => Number.isSafeInteger(value) && value >= 0,
  note: value => typeof value === 'string' && value.length <= 300 && value.isWellFormed() && !value.includes('\0'),
};

export function checkedSelection(value, outline) {
  if (value === null) return null;
  if (!allowed(value, ['key', 'changes', 'confirmed']) || !record(value.changes) ||
      typeof value.confirmed !== 'boolean') throw new Error('取舍表格式无效。');
  if (!outline?.beats?.length || typeof value.key !== 'string' || !value.key || value.key !== outline.key)
    throw new Error('主线版本已变化，请重新核对取舍。');
  const ids = new Set(outline.beats.map(beat => String(beat.number)));
  const changes = {};
  for (const [id, patch] of Object.entries(value.changes)) {
    if (!ids.has(id) || !allowed(patch, Object.keys(checks))) throw new Error('取舍表中的段落或修改项无效。');
    for (const [key, field] of Object.entries(patch)) {
      if (!checks[key](field)) throw new Error('请核对第 ' + id + ' 段的取舍、时长和备注。');
    }
    changes[id] = { ...patch };
  }
  return { key: value.key, changes, confirmed: value.confirmed };
}

// Keep the model's relative pace. Apply a multiplier only when the author
// changes a treatment. Restoring a zero-second cut needs a fresh weight.
const pace = { keep: 1, rewrite: 1, compress: 0.5, merge: 0.25, drop: 0 };
const sum = rows => rows.reduce((n, row) => n + row.seconds, 0);
function allocate(beats, originals, targetSeconds) {
  const auto = beats.filter(b => b.action !== 'drop' && !b.fixed);
  if (!auto.length) return;
  const existing = originals.filter(b => b.action !== 'drop' && b.seconds > 0);
  const fallback = existing.length ? sum(existing) / existing.length : 1;
  const weights = auto.map(beat => {
    const source = originals[beat.number - 1];
    const base = source.seconds > 0 && pace[source.action] ? source.seconds / pace[source.action] : fallback;
    return base * pace[beat.action];
  });
  const available = targetSeconds - sum(beats);
  if (available <= auto.length) {
    for (const b of auto) b.seconds = 1;
    return;
  }
  // Lower-bound each active segment at one second, then use largest remainders
  // to make the total exact. Stable ties follow original manuscript order.
  let remaining = available, weight = weights.reduce((s, w) => s + w, 0);
  const ordered = weights.map((w, i) => ({ w, beat: auto[i] })).sort((a,b) => a.w - b.w);
  const fractions = [];
  for (const { w, beat } of ordered) {
    const share = w * remaining / weight;
    if (share < 1) {
      beat.seconds = 1;
      remaining--;
      weight -= w;
    } else {
      beat.seconds = Math.floor(share);
      fractions.push({ beat, fraction: share - beat.seconds });
    }
  }
  fractions.sort((a,b) => b.fraction - a.fraction || a.beat.number - b.beat.number);
  for (const { beat } of fractions.slice(0, available - sum(auto))) beat.seconds++;
}

function hints(beat) {
  if (!beat) return '';
  const repair = beat.repair?.trim();
  return (repair && !['无','无需','无。'].includes(repair) ? ' ' + repair : '') +
    (beat.note ? ' 你在备注中写了「' + beat.note + '」。' : '');
}

function review(beats, total, target) {
  const issues = [];
  const issue = (number, message, blocking = false) => issues.push({ number, blocking, message });
  const active = beats.filter(b => b.action !== 'drop');
  const index = new Map(beats.map(b => [b.number, b]));
  for (const b of beats) {
    if (b.locked && (b.action === 'drop' || b.action === 'merge'))
      issue(b.number, '「' + b.title + '」已标为必留，请单独保留或取消必留。', true);
    if (b.action !== 'merge') continue;
    const into = index.get(b.mergeInto);
    if (!into || into === b || into.action === 'drop' || into.action === 'merge') {
      const reason = !into ? '缺少合并目标' : into === b ? '不能合并到自身' :
        '的合并目标「' + into.title + '」已' + actionLabels[into.action];
      issue(b.number, '「' + b.title + '」' + reason + '，请选择另一段独立保留的内容。', true);
    }
  }
  if (!active.length) {
    issue(0, '所有段落都已删减，请至少保留一段。', true);
    return issues;
  }
  if (total > target) issue(0, '超出目标片长 ' + (total - target) + ' 秒，请缩短固定时长或调长影片。', true);
  if (total < target) issue(0, '还有 ' + (target - total) + ' 秒未分配，请将至少一段设为自动配时或延长固定时长。', true);
  if (beats[0].action === 'drop')
    issue(beats[0].number, '开篇「' + beats[0].title + '」已删，请检查「' + active[0].title + '」能否引出全片。' + hints(beats[0]));
  const last = beats.at(-1);
  if (last.action === 'drop' && last !== beats[0])
    issue(last.number, '收束段「' + last.title + '」已删，请检查「' + active.at(-1).title + '」能否回应开篇。' + hints(last));
  // A merged setup still exists, but it may now occur after its payoff.
  const position = b => b.action === 'merge' ? b.mergeInto : b.number;
  for (const b of active) {
    for (const n of b.dependsOn || []) {
      const before = index.get(n);
      if (!before || before.action === 'drop') {
        const name = before ? '「' + before.title + '」' : '第 ' + n + ' 段';
        issue(b.number, '「' + b.title + '」缺少' + name + '的铺垫，请恢复这一段或在前文补足衔接。' + hints(before));
      } else if (position(before) > position(b)) {
        issue(b.number, '合并后「' + before.title + '」晚于「' + b.title + '」，请调整合并位置，提前交代铺垫。' + hints(before));
      }
    }
  }
  return issues;
}

export function selectionReport(outline, selection, minutes = 90) {
  if (!Number.isInteger(minutes) || minutes < 2 || minutes > 240)
    throw new Error('电影时长请填写 2 至 240 分钟的整数。');
  const targetSeconds = minutes * 60;
  const original = outline?.beats || [];
  const changes = checkedSelection(selection ?? null, outline)?.changes || {};
  const beats = original.map(b => {
    const patch = changes[b.number] || {};
    const action = patch.action ?? b.action;
    const fixed = action !== 'drop' && patch.seconds !== undefined;
    return { ...b, action, locked: patch.locked ?? false, note: patch.note?.trim() || '',
      fixed, seconds: fixed ? patch.seconds : 0,
      mergeInto: action === 'merge' ? patch.mergeInto ?? b.mergeInto ?? 0 : 0 };
  });
  allocate(beats, original, targetSeconds);
  const totalSeconds = sum(beats);
  return { beats, issues: review(beats, totalSeconds, targetSeconds), totalSeconds, targetSeconds };
}
