import { icon as sharedIcon } from '../icons.js';
import { request } from '../cloud.js';

export const $ = id => document.getElementById(id);
export const roleName = user => user.isSuperAdmin ? '超级管理员' : user.isAdmin ? '管理员' : '普通用户';
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c]);
const icons = {
  overview: '<rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/>',
  wallet: '<path d="M20 8V6H5a2 2 0 0 0 0 4h16v10H5a2 2 0 0 1-2-2V8m17-2V3L5 6m16 7h-4a2 2 0 1 0 0 4h4"/>',
  layers: '<ellipse cx="12" cy="6" rx="8" ry="3.3"/><path d="M4 6v12c0 4.4 16 4.4 16 0V6M4 12c0 4.4 16 4.4 16 0"/>',
  active: '<path d="M2 12h5l3-9 4 18 3-9h5"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M7.5 3v4m9-4v4M3 10h18m-13 4h.2m3.8 0h.2m3.8 0h.2M8 17h.2m3.8 0h.2"/>',
  receipt: '<path d="M5 3l2.3 1.7L9.6 3 12 4.7 14.4 3l2.3 1.7L19 3v18l-2.3-1.7-2.3 1.7-2.4-1.7L9.6 21l-2.3-1.7L5 21ZM9 10h6m-6 4h4"/>',
  tasks: '<rect x="4" y="4.5" width="16" height="17" rx="2.5"/><rect x="9" y="2.5" width="6" height="4" rx="1" fill="white"/><path d="m8.5 14 2 2 5-5"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.4 9a2.7 2.7 0 0 1 5.4 0c0 2.5-2.8 2.6-2.8 4.5m0 3h.01"/>',
  prev: '<path d="m15 6-6 6 6 6"/>',
  ban: '<circle cx="12" cy="12" r="9"/><path d="m6 6 12 12"/>',
  shield: '<path d="m12 2 8 3v6c0 6-6 10-8 11-2-1-8-5-8-11V5Zm-3 9 2 2 4-4"/>',
  yen: '<circle cx="12" cy="12" r="9.5"/><path d="m9 7 3 4 3-4m-6 4h6m-6 3h6m-3-3v6"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V3H4v13h1"/>',
  filter: '<path d="M3 5h18l-7 8v6l-4 2v-8z"/>',
};
export const icon = name => Object.hasOwn(icons, name)
  ? `<svg viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`
  : sharedIcon(name);

export const sections = {
  overview: ['运营概览', 'overview'],
  users: ['用户管理', 'people'],
  activity: ['操作日志', 'history'],
  ledger: ['积分流水', 'layers'],
  orders: ['充值订单', 'receipt'],
  novels: ['小说作品', 'open-book'],
  dramas: ['短剧作品', 'clapperboard'],
  jobs: ['生成任务', 'tasks'],
};
export const categories = { account: '账号', novel: '小说', drama: '短剧', points: '积分', model: '模型', admin: '管理' };
export const kinds = { signup: '注册赠送', recharge: '充值入账', model: '模型消耗', adjustment: '后台调整' };
export const channels = { wechat: '微信支付', alipay: '支付宝' };
export const actions = {
  generate: '正文生成', review: '小节核对', blueprint: '新书蓝图', 'auto-chapter': '章节规划', companion: '小书童对话',
  'chapter-assessment': '完章检查', drama: '短剧创作', segment: '分节续写', chapter: '章节创作', automatic: '自动创作',
  director: '整书创作', analysis: '全剧分析', script: '分集编剧', prompts: '提示词生成', media: '素材生成',
  auto: '自动创作', extract: '提取资料', organize: '整理资料', voice: '角色样音', analyze: '分析剧集',
  batchRun: '批量改编', regen: '重写提示词', image: '生成图片', episodeImages: '批量生图', clip: '生成视频', allClips: '批量生成视频',
};
export const actionName = key => Object.hasOwn(actions, key) ? actions[key] : key;
export const statusNames = {
  abnormal: '失败与冲突', ongoing: '进行中',
  disabled: '已停用', active: '正常', settled: '已结算', pending: '待结算', unreported: '未上报', cancelled: '已取消',
  creating: '创建中', closing: '关闭中', closed: '已关闭', paid: '已支付', draft: '草稿', writing: '有正文',
  imported: '已导入', analyzed: '已分析', scripted: '有分镜', queued: '排队中', running: '运行中', paused: '已暂停',
  pausing: '暂停中', awaiting_commit: '待确认', failed: '失败', conflict: '有冲突', completed: '已完成', success: '成功',
};
export const badge = (status, label) => {
  const color = ['active','paid','settled','success','completed','scripted'].includes(status) ? 'green'
    : ['disabled','failed','conflict'].includes(status) ? 'red'
    : ['pending','creating','closing','queued','unreported','awaiting_commit','pausing'].includes(status) ? 'amber'
    : ['writing','analyzed','running'].includes(status) ? 'blue' : 'gray';
  return `<span class="status ${color}">${esc(label || statusNames[status] || status)}</span>`;
};
export const tag = kind => `<span class="tag ${({account:'blue', novel:'indigo', drama:'amber', points:'green', admin:'gray', model:'pink'})[kind]}">${esc(categories[kind] || kind)}</span>`;
export const empty = (title, hint = '', symbol = 'search') =>
  `<div class="empty">${icon(symbol)}<strong>${esc(title)}</strong>${hint ? `<p>${esc(hint)}</p>` : ''}</div>`;
export const loading = '<div class="splash" role="status"><span class="loader"></span>加载中…</div>';
export function avatar(name, large = false) {
  const letter = Array.from(name || '访')[0];
  return `<span aria-hidden="true" class="avatar ${large ? 'large' : ''} ${['indigo','amber','green','blue','pink','orange'][letter.codePointAt(0) % 6]}">${esc(letter.toUpperCase())}</span>`;
}
export const userLink = (row, sub = '') => row.userId || row.id && row.isAdmin != null
  ? `<button class="who" data-user="${esc(row.userId || row.id)}">${avatar(row.name)}<span>${esc(row.name || '未知用户')}${sub ? `<small>${esc(sub)}</small>` : ''}</span></button>`
  : `<span class="muted">${row.kind==='admin' ? '系统' : '访客'}</span>`;

const decimal = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 7 });
export const number = n => n == null ? '—' : decimal.format(n);
export const yuan = fen => fen == null ? '—' : '¥' + (fen / 100).toLocaleString('zh-CN', {minimumFractionDigits:2,maximumFractionDigits:2});
const timestamp = new Intl.DateTimeFormat('sv-SE', { timeZone:'Asia/Shanghai', dateStyle:'short', timeStyle:'medium' });
export const time = (date, full = false) => !date ? '—' : timestamp.format(new Date(date)).slice(full ? 0 : 5, full ? undefined : 16);
export const day = date => time(date,true).slice(0,10);
export const base = '/api/v1/admin';
export async function api(path, options) {
  try {
    return await request(base + path, options);
  } catch (error) {
    if ([401,403].includes(error.status)) {
      const session = await request('/api/v1/session').catch(() => null);
      if (!session?.user?.isAdmin) location.reload();
    }
    throw error;
  }
}
let toastTimer;
export function toast(message) {
  clearTimeout(toastTimer);
  const notice = $('notice');
  notice.textContent = message;
  if (notice.showPopover) {
    notice.popover = 'manual';
    notice.showPopover();
  }
  notice.classList.add('show');
  toastTimer = setTimeout(() => {
    notice.classList.remove('show');
    notice.hidePopover?.();
  }, 2800);
}
export const errorMessage = error => error instanceof TypeError ? '网络连接异常，请稍后重试。' : error.message;
export const button = (action, label, symbol, style = 'btn') =>
  `<button type="button" class="${style}" data-action="${action}" title="${esc(label)}" aria-label="${esc(label)}">${symbol ? icon(symbol) : ''}${style.includes('square') ? '' : `<span>${esc(label)}</span>`}</button>`;

export function fields(rows) {
  return `<dl>${rows.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value === '' || value == null ? '—' : value)}</dd></div>`).join('')}</dl>`;
}
export function dialogFrame(key, title, html) {
  return `<header class="panel-head"><h2 id="${key}-title">${esc(title)}</h2>${button('close','关闭','x','square')}</header>${html}`;
}
