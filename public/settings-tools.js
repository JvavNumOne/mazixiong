import { bookMapLimits, mapLimits, prepareStoryMap } from './story-map-data.js';
import { plotTerms } from './plots.js';
import { applyReviewedHooks } from './book-hooks.js';
import { catalog } from './reading-catalog.js';
import { asOfChapter } from './story-context.js';

const kinds = ['person', 'relation', 'place', 'scene', 'beat', 'world', 'custom', 'plot', 'exclude', 'hook', 'reference'];
const str = { type: 'string' };
export const actionSchema = { type: 'array', items: {
  type: 'object', additionalProperties: false, required: ['kind', 'scope', 'name', 'target', 'value', 'detail'],
  properties: { kind: { ...str, enum: kinds }, scope: { ...str, enum: ['book', 'chapter'] },
    name: str, target: str, value: str, detail: str },
} };
export const settingsPrompt = `settings 仅在作者明确要求操作写作台的设定或词库时选用，先返回待确认的 actions，不写正文。比如“把本章甲乙的关系设成师徒，选师门分歧”提供 relation 和 plot 两项。讨论、询问和只要求写出某个情节均不修改设定。其他 intent 的 actions 一律为空。每项 scope 默认 chapter，明确提出全书时才选 book。最多八项，不操作账号、费用、模型或文件。没有授权的字段留空。
person 用 name、value 身份与目标、detail 性格。relation 用 name 起点、target 终点、value 关系、detail 说明。place、beat 用 name 和 detail，scene 用 name、target 地点、detail 并切换本章场景。world 用 detail 追加限制，custom 用 name、target 类别和 detail。plot 或 exclude 用 name 选入或排除本章的词库原词。reference 用 name 填要优先参考的书目原名。hook 用 name 标题、value 在本章唯一的逐字原文、detail 后续交代事项。需要覆盖或补充几项时，分别列出对应的操作。`;

const trim = (s, max) => typeof s === 'string' ? s.trim().slice(0, max) : '';
const error = message => { throw new Error(message); };
export function readActions(value) {
  if (!Array.isArray(value) || !value.length || value.length > 8) return [];
  const actions = [];
  for (const item of value) {
    if (!kinds.includes(item?.kind) || !['book', 'chapter'].includes(item.scope)) return [];
    const { kind, scope } = item;
    const name = trim(item.name, mapLimits.name);
    if (!name && kind !== 'world') return [];
    actions.push({ kind, scope, name, target: trim(item.target, mapLimits.name),
      value: trim(item.value, kind === 'hook' ? 400 : mapLimits.short), detail: trim(item.detail, mapLimits.detail) });
  }
  return actions;
}

// Build on copies. Nothing is persisted until the author approves the complete
// change list. No arbitrary object paths, generated IDs or executable strings.
export function previewActions(book, chapter, raw) {
  const actions = readActions(raw);
  if (!actions.length) error('没有读到可执行的设定，请说明要调整的项目。');
  const bookEdit = {}, chapterEdit = {}, lines = [];
  function unique(items, name) {
    const found = items.filter(item => item.name.trim() === name);
    if (found.length > 1) error('“' + name + '”有同名条目，请先在设定里区分。');
    return found[0];
  }
  const id = () => crypto.randomUUID();
  for (const { kind, name, value, detail, target, scope } of actions) {
    const global = scope === 'book';
    const label = global ? '全书' : '本章';
    const limit = global ? bookMapLimits : mapLimits;
    const line = (...parts) => lines.push(parts.filter(Boolean).join(' · '));
    if (kind === 'plot' || kind === 'exclude') {
      if (!plotTerms.includes(name)) error('脑洞词库中未找到“' + name + '”。');
      const selected = new Set(chapterEdit.plots ?? chapter.plots);
      const blocked = new Set(chapterEdit.blockedPlots ?? chapter.blockedPlots);
      if (kind === 'plot') { selected.add(name); blocked.delete(name); }
      else { selected.delete(name); blocked.add(name); }
      if (selected.size > 12) error('本节最多选 12 个情节词。');
      chapterEdit.plots = [...selected];
      chapterEdit.blockedPlots = [...blocked];
      line('本章', kind === 'plot' ? '固定情节词' : '排除情节词', name);
      continue;
    }
    if (kind === 'reference') {
      const entry = catalog.find(item => item.title === name.replace(/^《|》$/gu, ''));
      if (!entry) error('参考书目中找不到《' + name + '》。');
      bookEdit.referenceIds = [...new Set([entry.id, ...(bookEdit.referenceIds || book.referenceIds || [])])];
      bookEdit.useKnowledge = true;
      line('全书', '开启知识库并优先参考《' + entry.title + '》');
      continue;
    }
    if (kind === 'hook') {
      const hooks = bookEdit.hooks ||= structuredClone(book.hooks || []);
      if (!applyReviewedHooks({ ...book, hooks }, chapter, 0, chapter.body.length,
        { newHooks: [{ title: name, note: detail, quote: value }] })) error('请为伏笔提供本章唯一且不重叠的原句和回收方向。');
      line('本章伏笔', name, value, detail);
      continue;
    }
    const map = global ? (bookEdit.bible ||= structuredClone(book.bible)) : (chapterEdit.map ||= structuredClone(chapter.map));
    prepareStoryMap(map);
    const visible = !global && asOfChapter({ ...book, bible: bookEdit.bible || book.bible }, chapter).bible;
    function get(group, itemName, attrs) {
      if (!itemName) error('请明确人物或地点名称。');
      const existing = unique(map[group], itemName);
      if (existing) return existing;
      if (map[group].length >= limit[group]) error('已达到设定条目上限。');
      const source = visible && group !== 'beats' && unique(visible[group], itemName);
      const item = { ...attrs, name: itemName, id: id() };
      if (source) {
        for (const field of ['role', 'personality', 'detail', 'place', 'status', 'state']) {
          if (source[field]) item[field] = source[field];
        }
        item[{ characters: 'bookPersonId', locations: 'bookLocationId', scenes: 'bookSceneId' }[group]] = source.id;
        if (group === 'characters') item.bookStateOrigin = { state: item.state || '', status: item.status || '' };
      }
      map[group].push(item);
      return item;
    }
    if (kind === 'world') {
      const dest = global ? bookEdit : map;
      const next = [dest.world ?? (global ? book.world : ''), detail].filter(Boolean).join('\n');
      if (!detail || next.length > (global ? limit.world : limit.chapterWorld)) error('请核对世界观内容和长度。');
      dest.world = next;
      line(label, '补充世界观', detail);
    } else if (kind === 'person') {
      const item = get('characters', name, { role: '', personality: '' });
      if (value) item.role = value;
      if (detail) item.personality = detail;
      line(label, '人物', name, item.role, item.personality);
    } else if (kind === 'relation') {
      if (!target || name === target || !value) error('请明确关系两端的人物和关系名称。');
      const ids = [name, target].map(person => {
        const existing = unique(map.characters, person);
        if (existing) return existing.id;
        if (!visible || !unique(visible.characters, person)) error('请先创建人物“' + person + '”。');
        line('本章', '引入人物', person);
        return get('characters', person, {}).id;
      });
      const edges = map.relations.filter(edge => edge.from === ids[0] && edge.to === ids[1]);
      if (edges.length > 1) error('同一方向有多条关系，请到画布中指定。');
      if (!edges.length && map.relations.length >= limit.relations) error('已达到关系上限。');
      const edge = edges[0] || { id: id(), from: ids[0], to: ids[1], fromKind: 'person', toKind: 'person' };
      if (!edges.length) map.relations.push(edge);
      line(label, name + ' → ' + target, edge.label ? edge.label + ' 改为 ' + value : value, detail);
      edge.label = value;
      if (detail || !edges.length) edge.detail = detail;
    } else if (kind === 'custom') {
      if (!target || target.length > mapLimits.groupName) error('请给自定义类别起一个短名称。');
      let group = unique(map.customGroups, target);
      if (!group) {
        if (map.customGroups.length >= limit.customGroups) error('已达到自定义类别上限。');
        map.customGroups.push(group = { id: id(), name: target, nodes: [] });
      }
      let item = unique(group.nodes, name);
      if (!item) {
        if (group.nodes.length >= limit.customNodes) error('已达到类别条目上限。');
        group.nodes.push(item = { id: id(), name });
      }
      item.detail = detail;
      line(label, target, name, detail);
    } else {
      const group = { beat: 'beats', place: 'locations', scene: 'scenes' }[kind];
      const item = get(group, name, { detail: '', ...(kind === 'scene' ? { place: '', location: '' } : {}) });
      if (detail) item.detail = detail;
      if (kind === 'scene') {
        const place = get('locations', target || item.place, { detail: '' });
        Object.assign(item, { place: place.name, location: place.id });
        if (!global) map.activeScene = item.id;
      }
      line(label, { beat: '情节', place: '地点', scene: global ? '场景' : '切换场景' }[kind], name, item.place, item.detail);
    }
  }
  return { bookEdit, chapterEdit, lines };
}
