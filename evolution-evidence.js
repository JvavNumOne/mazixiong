import { uniqueOccurrence } from './book-hooks.js';
import { mapLimits } from './story-map-data.js';

const text = (value, limit = mapLimits.detail) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const key = name => name.normalize('NFKC').toLowerCase();
function nameOf(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  return name.length <= mapLimits.name && !/[\p{C}\r\n]/u.test(name) && !/^(?:未知|未命名|路人甲|暂无|待定|null|undefined)$/iu.test(name) ? name : '';
}

// Limit individual changes per section, not the book's total population.
function entries(list, limit, parse) {
  const found = new Map();
  if (!Array.isArray(list)) return [];
  for (const item of list.slice(0, 24)) {
    if (!item || typeof item !== 'object') continue;
    const entry = parse(item);
    if (!entry) continue;
    const id = entry.name ? key(entry.name) : JSON.stringify([key(entry.from), key(entry.to)]);
    if (!found.has(id) && found.size >= limit) continue;
    found.set(id, entry);
  }
  return [...found.values()];
}

function character(item) {
  const name = nameOf(item.name);
  const role = text(item.role, mapLimits.short);
  return name && role && { name, role, personality: text(item.personality) };
}

function location(item) {
  const name = nameOf(item.name);
  return name && { name, detail: text(item.detail) };
}

function scene(item) {
  const name = nameOf(item.name);
  const place = nameOf(item.place);
  return name && place && { name, place, detail: text(item.detail) };
}

// A death locks the character out of future casts. Prefer missing an ambiguous
// report to freezing a character on the basis of a threat, a rumour or a dream.
function explicitDeath(quote, name) {
  const uncertain = /[？?]|传言|谣言|据说|听说|听闻|风闻|传闻|有人说|听人说|以为|梦[见到里中]|若是|假如|如果|也许|或许|恐怕|可能|似乎|仿佛|疑似|要是|万一|险些|差点|差一点|几乎|假死|诈死|装死|生死未卜|不知死活|下落不明|尚有气息|死里逃生/u;
  const negated = /(?:没有?|未曾?|不会?|并非|快要?|将要?|就要)(?:真的?|已经|曾经)?(?:死|咽|断气|身亡|离世|去世|毙命|遇难|气绝)/u;
  if (uncertain.test(quote) || negated.test(quote)) return false;
  const clause = quote.slice(quote.indexOf(name) + name.length).split(/[。！？；\n]/u, 1)[0].slice(0, 42);
  if (/^的(?!尸体|遗体|遗骸)|看[到见着]|目睹|听到|得知|说[道过]?|[笑烦吓急杀砍打掐撞毒]死了/u.test(clause)) return false;
  return /死(?:了|去|于|在|亡)|身亡|离世|去世|逝世|辞世|病故|病逝|阵亡|战死|殉职|遇难|牺牲了|毙命|气绝|断了?气|[咽断]下?了?最后一口气|停止了呼吸|再也没有呼吸|的(?:尸体|遗体|遗骸)/u.test(clause);
}

// A proposal is not evidence. Never carry a model-supplied ID, state, graph link
// or quote through the planning step, even if a gateway ignores the schema.
export function readProposals(value) {
  return {
    characters: entries(value?.characters, 4, character),
    locations: entries(value?.locations, 3, location),
    scenes: entries(value?.scenes, 3, scene),
  };
}

// Validate against only the new prose on both sides of the save boundary.
// Existing names/IDs, author overrides and chronology are resolved by the map.
export function readEvolution(value, segment) {
  const source = typeof segment === 'string' ? segment : '';
  function witnessed(parse) {
    return item => {
      const quote = typeof item.quote === 'string' ? item.quote.trim() : '';
      if (quote.length < 6 || quote.length > 200 || uniqueOccurrence(source, quote) < 0) return null;
      const entry = parse(item);
      if (!entry) return null;
      if (entry.from) {
        if (!quote.includes(entry.from) || !quote.includes(entry.to)) return null;
      } else if (!quote.includes(entry.place || entry.name)) return null;
      if (entry.status === 'dead' && !explicitDeath(quote, entry.name)) return null;
      return { ...entry, quote };
    };
  }
  return {
    characters: entries(value?.characters, 4, witnessed(character)),
    locations: entries(value?.locations, 3, witnessed(location)),
    scenes: entries(value?.scenes, 3, witnessed(item => {
      const entry = scene(item);
      return entry && { ...entry, active: item.active === true };
    })),
    states: entries(value?.states, 6, witnessed(item => {
      const name = nameOf(item.name);
      const state = text(item.state);
      if (!name || !state || !['active', 'absent', 'dead'].includes(item.status)) return null;
      return { name, status: item.status, state };
    })),
    relations: entries(value?.relations, 6, witnessed(item => {
      const from = nameOf(item.from);
      const to = nameOf(item.to);
      const label = text(item.label, mapLimits.short);
      if (!from || !to || !label || key(from) === key(to)) return null;
      return { from, to, label, detail: text(item.detail) };
    })),
  };
}
