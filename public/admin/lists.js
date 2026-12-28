import { esc, userLink, actionName, number, yuan, tag, badge, kinds, categories, channels, time, empty,
  sections, statusNames, button, icon, roleName } from './ui.js';

export const filters = {
  users: ['账号、邮箱、编号或备注', 'active disabled', {user:'普通用户',admin:'管理员',super:'超级管理员'}, '注册'],
  ledger: ['用户、模型、流水号或原因', 'settled pending unreported cancelled', {...kinds,novel:'小说消耗',drama:'短剧消耗'}, '入账 / 预留'],
  orders: ['用户、订单号或交易号', 'paid pending creating closing closed', channels, '支付 / 下单'],
  activity: ['用户、操作或详情', 'success failed', categories, '操作'],
  jobs: ['用户、作品或任务编号', 'ongoing abnormal running queued paused pausing awaiting_commit completed failed cancelled conflict', {novel:'小说',drama:'短剧'},'更新'],
  novels: ['书名、作者或题材', 'draft writing', null, '章节更新'],
  dramas: ['剧名、作者或题材', 'scripted analyzed imported', {local:'本机快照',cloud:'云端原著'}, '更新'],
};
const statusLabel = (key, value) => key==='orders' && value==='pending' ? '待支付' : statusNames[value] || value;
const textCell = (value, extra = '') => `<span class="clip" title="${esc(value)}">${esc(value || '—')}</span>${extra ? `<small class="clip" title="${esc(extra)}">${esc(extra)}</small>` : ''}`;
const signed = n => (Number(n)>0 ? '+' : '') + number(n);
const desc = row => [row.targetName && '对象：'+row.targetName, row.detail].filter(Boolean).join(' · ');
const modelInfo = row => row.kind==='model' ? actionName(row.action) : row.kind==='adjustment' ? row.reason : row.orderId;
const stamp = (v, full) => full ? time(v, true) : `<time title="${esc(time(v,true))}">${esc(time(v))}</time>`;

function columns(key, adminId, csv) {
  const owner = ['用户', r => csv ? r.name : userLink(r)];
  const state = ['状态', r => csv ? statusLabel(key,r.status) : badge(r.status,statusLabel(key,r.status))];
  const updated = ['更新时间', r => stamp(r.updatedAt,csv)];
  const title = ['作品名称', r => csv ? r.title : `<button data-row class="title-cell"><span class="tile ${key==='novels'?'indigo':'amber'}">${icon(sections[key][1])}</span><span>${textCell(r.title,r.genre)}</span></button>`];
  const map = {
    users: [
      ['用户', r => csv ? r.name : userLink(r, r.isAdmin ? roleName(r) : r.email || 'ID  '+r.id.slice(0,8))],
      ['账号状态', r => csv ? r.disabled ? '已停用' : '正常' : badge(r.disabled?'disabled':'active')],
      ['可用积分', r => csv ? r.available : number(r.available)],
      ['累计消耗', r => csv ? r.consumed : number(r.consumed)],
      ['小说 / 短剧', r => `${r.novels} / ${r.dramas}`],
      ['注册时间', r => stamp(r.createdAt,csv)], ['最近活跃', r => stamp(r.lastActiveAt,csv)],
    ],
    activity: [owner, ['分类', r => csv ? categories[r.kind] : tag(r.kind)], ['操作', r => csv ? r.action : textCell(r.action)],
      ['操作详情', r => csv ? desc(r) : textCell(desc(r))],
      ['结果', r => csv ? r.status : badge(r.status<400 ? 'success' : 'failed')], ['操作时间',r => stamp(r.createdAt,csv)]],
    ledger: [owner, ['变动类型', r => csv ? kinds[r.kind] : textCell(kinds[r.kind], modelInfo(r))],
      ['变动积分',r => csv ? r.delta : `<b class="${r.delta>0?'positive':r.delta<0?'negative':''}">${signed(r.delta)}</b>`],
      ['变动后余额',r => csv ? r.balanceAfter : number(r.balanceAfter)], state,
      ['模型 / 经办人', r => csv ? r.model || r.adminName : textCell(r.model || r.adminName)],
      ['变动时间', r => stamp(r.settledAt||r.createdAt,csv)]],
    orders: [owner, ['订单号', r => csv ? r.id : `<span class="mono">${esc(r.id.slice(0,9))}…${esc(r.id.slice(-6))}</span>`],
      ['支付渠道', r => channels[r.channel]], ['金额', r => csv ? r.amountFen/100 : yuan(r.amountFen)], ['积分',r => number(r.points)],
      state, ['支付 / 下单',r => stamp(r.paidAt || r.createdAt,csv)]],
    jobs: [owner, ['分类',r => csv ? categories[r.kind] : tag(r.kind)], ['作品名称', r => csv ? r.title : textCell(r.title)],
      ['任务类型', r => csv ? actionName(r.action) : textCell(actionName(r.action))], state, updated],
    novels: [title, owner, ['章节数', r => number(r.chapters)], ['正文字数', r => number(r.characters)], state, ['章节更新',updated[1]]],
    dramas: [title, owner, ['分镜完成 / 集数',r => `${r.planned} / ${r.episodes}`], ['镜头数',r => number(r.shots)],
      ['图片 / 视频',r => `${r.images} / ${r.videos}`],state,updated],
  };
  const result = map[key];
  if (csv) {
    result.unshift(['编号',r=>r.id]);
    if (key!=='users') result.push(['用户编号', r=>r.userId]);
    if (key==='ledger') result.push(['用途 / 调整原因',modelInfo], ['订单号', r=>r.orderId], ['预留积分',r=>r.reserved]);
    if (key==='orders') result.push(['交易号',r=>r.transactionId],['支付时间',r=>time(r.paidAt,true)]);
    if (key==='users') result.push(['角色',roleName],['累计充值积分',r=>r.recharged],
      ['小说消耗',r=>r.novelConsumed],['短剧消耗',r=>r.dramaConsumed]);
  } else {
    result.push([key==='activity'?'查看':'操作', r => `<div class="row-actions">${key==='users' && r.id!==adminId && !r.isSuperAdmin ?
      `<button class="link" data-adjust="${esc(r.id)}">调积分</button>` : ''}<button class="link" data-row>详情</button></div>`]);
  }
  return result;
}

export function table(key, rows, me) {
  if (!rows.length) return empty('暂无记录','可以稍后刷新，或尝试更换筛选条件。',sections[key][1]);
  const cols = columns(key,me.id,false);
  return `<div class="table-scroll"><table class="t-${key}"><thead><tr>${cols.map(([name])=>`<th>${name}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r,i) => `<tr data-index="${i}">${cols.map(([label,render])=>`<td data-label="${label}">${render(r)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function select(key, label, values, selected) {
  return `<label class="select"><select aria-label="${label}" name="${key}"><option value="">${label}</option>
    ${Object.entries(values).map(([value,name])=>`<option value="${value}" ${selected===value?'selected':''}>${esc(name)}</option>`).join('')}</select>${icon('chevron-down')}</label>`;
}
export function toolbar(key, query, user) {
  const [hint, status, kind, dateField] = filters[key];
  return `<form class="filters" id="filters">
    <label class="input-search">${icon('search')}<input name="q" type="search" aria-label="搜索${sections[key][0]}" placeholder="${hint}" value="${esc(query.q)}" maxlength="160"></label>
    ${kind ? select('kind', key==='orders'?'全部渠道':key==='users'?'全部角色':key==='dramas'?'全部来源':'全部类型',kind,query.kind):''}
    ${select('status','全部状态',Object.fromEntries(status.split(' ').map(s=>[s,statusLabel(key,s)])),query.status)}
    <div class="dates" title="按${dateField}时间筛选"><input type="date" name="from" aria-label="${dateField}开始日期" value="${esc(query.from)}"><span>至</span><input type="date" name="to" aria-label="${dateField}结束日期" value="${esc(query.to)}"></div>
    <button class="btn primary">查询</button><button type="button" data-action="reset" class="link">重置</button>
    ${query.userId || query.bookId ? `<div class="scope">
      ${query.userId ? `<button class="tag indigo" type="button" data-action="unscope">${icon('person')}${esc(user?.name || query.userId)}${icon('x')}</button>`:''}
      ${query.bookId ? `<button class="tag gray" type="button" data-action="unbook">作品编号 · ${esc(query.bookId)}${icon('x')}</button>`:''}
    </div>`:''}
  </form>`;
}
export function listPage(key, result, me, query, user) {
  const { total,page,limit,items,summary } = result;
  const pages = Math.max(1,Math.ceil(total/limit));
  const stats = summary ? `<div class="summary">${Object.entries({consumed:'模型消耗',recharged:'充值入账',increased:'后台发放',decreased:'后台扣减'}).map(([field,label])=>`<div><span>${label}</span><b>${number(summary[field])}</b></div>`).join('')}</div>` : '';
  return `<section class="card list-card">${toolbar(key,query,user)}${stats}
    ${table(key,items,me)}
    <div class="pagination"><span>共 ${number(total)} 条</span>${select('limit','每页条数',{15:'15 条 / 页',30:'30 条 / 页',50:'50 条 / 页',100:'100 条 / 页'},String(limit)).replace('<option value="">每页条数</option>','')}
      <div class="pages"><button aria-label="上一页" class="square" data-page="${page-1}" ${page<=1?'disabled':''}>${icon('prev')}</button>
      <span>${page} / ${pages}</span><button aria-label="下一页" class="square" data-page="${page+1}" ${page>=pages?'disabled':''}>${icon('chevron-right')}</button></div>
    </div></section>`;
}

export function download(key, result) {
  const cols = columns(key,null,true);
  // Preserve numeric debits. Treat all other formula-like input as literal text in spreadsheet apps.
  const quote = value => {
    let v = String(value ?? '');
    if (/^[\s\uFEFF]*[=+\-@]/u.test(v) && !/^-?\d+(\.\d+)?$/.test(v)) v = "'"+v;
    return '"' + v.replaceAll('"','""') + '"';
  };
  const lines = [cols.map(c => c[0]), ...result.items.map(r => cols.map(([,get]) => get(r)))];
  const csv = lines.map(line => line.map(quote).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.download = `码字熊-${sections[key][0]}-第${result.page}页.csv`;
  a.href = URL.createObjectURL(new Blob(['\uFEFF',csv], {type:'text/csv;charset=utf-8'}));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
