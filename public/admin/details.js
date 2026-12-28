import { $, api, avatar, badge, button, dialogFrame, empty, errorMessage, esc, fields, icon, kinds,
  channels, actionName, number, yuan, categories, statusNames, time, loading, toast, sections, userLink, roleName } from './ui.js';

const titles = { ledger:'积分明细', orders:'订单详情', activity:'操作详情', jobs:'任务详情', users:'用户详情', novels:'小说详情', dramas:'短剧详情' };
const viewTime = v => time(v,true);
const deepLink = (key, id, label = sections[key][0], params = '') =>
  `<a class="deep" href="#${key}?userId=${esc(id)}${params}">${icon(sections[key][1])}${esc(label)}${icon('chevron-right')}</a>`;

function profile(user, me) {
  const { id, name, disabled, isAdmin, isSuperAdmin } = user;
  const mayRevoke = !disabled && user.sessions>0 && !isSuperAdmin && (!isAdmin || me.isSuperAdmin);
  return `<div class="profile">${avatar(name,true)}<div><h3>${esc(name)}</h3><span>${roleName(user)}</span></div>${badge(disabled?'disabled':'active')}</div>
    <section class="balance">
      <div>可用积分 <strong>${number(user.available)}</strong></div>
      ${id !== me.id && !isSuperAdmin ? button('points','调整积分','plus','btn primary') : ''}
      <div class="figures">${[['预留',user.held],['累计消耗',user.consumed],['累计充值',user.recharged]].map(([k,v])=>`<span>${k}<b>${number(v)}</b></span>`).join('')}</div>
      <div class="spent">${deepLink('ledger',id,'小说消耗 '+number(user.novelConsumed),'&amp;kind=novel&amp;status=settled')}
        ${deepLink('ledger',id,'短剧消耗 '+number(user.dramaConsumed),'&amp;kind=drama&amp;status=settled')}</div>
    </section>
    <div class="shortcuts">
      ${deepLink('novels',id,`小说 · ${user.novels} 本`)}${deepLink('dramas',id,`短剧 · ${user.dramas} 部`)}
      ${deepLink('ledger',id)}${deepLink('orders',id)}${deepLink('activity',id)}${deepLink('jobs',id)}
    </div>
    <h4>账号信息</h4>
    ${fields([['用户编号',id],['邮箱',user.email],['注册时间',viewTime(user.createdAt)],['最近活跃',viewTime(user.lastActiveAt)],['有效会话',user.sessions],...(disabled ? [['停用时间',viewTime(user.disabledAt)]] : [])])}
    <h4>内部备注 ${!isSuperAdmin || id===me.id ? button('note','编辑','pen','link') : ''}</h4><p class="note">${esc(user.note || '暂无备注')}</p>
    ${isAdmin && !mayRevoke ? '' : `<div class="panel-foot">${mayRevoke ? button('sessions','撤销全部会话','exit') : ''}
    ${isAdmin ? '' : button('status',disabled?'启用账号':'停用账号',disabled?'check':'ban',disabled?'btn':'btn danger')}</div>`}`;
}

function work(key, row, page) {
  const novel = key==='novels';
  const count = novel ? row.chapters : row.episodes;
  const offset = (page-1)*500;
  const paging = count>500 ? `<div class="pages"><button class="square" aria-label="上一页目录" data-directory="${page-1}" ${page<=1?'disabled':''}>${icon('prev')}</button>
    <span>${page} / ${Math.ceil(count/500)}</span>
    <button class="square" aria-label="下一页目录" data-directory="${page+1}" ${count<=offset+500?'disabled':''}>${icon('chevron-right')}</button></div>` : '';
  return `<div class="profile"><span class="tile large ${novel?'indigo':'amber'}">${icon(sections[key][1])}</span><div><h3>${esc(row.title)}</h3>${userLink(row)}</div>${badge(row.status)}</div>
    ${fields([['作品编号',row.id],['题材',row.genre],...(novel ? [['章节数',number(count)],['正文字数',number(row.characters)]] :
      [['原著来源',row.kind==='local'?'本机快照':'云端原著'],['分镜进度',`${row.planned} / ${count} 集`],['镜头数',number(row.shots)],['素材版本',`图片 ${row.images} · 视频 ${row.videos}`]]),
    [novel?'章节更新':'更新时间',viewTime(row.updatedAt)]])}
    ${row.summary?`<h4>作品简介</h4><p class="note">${esc(row.summary)}</p>`:''}
    <div class="shortcuts">${deepLink('jobs',row.userId,'相关任务','&amp;kind='+(novel?'novel':'drama')+'&amp;bookId='+encodeURIComponent(row.id))}${deepLink(key,row.userId,'该用户的'+(novel?'小说':'短剧'))}</div>
    <div class="directory-heading"><h4>${novel?'章节目录':'分集明细'}<span>共 ${number(count)} 条</span></h4>${paging}</div>
    ${row.contents.length ? `<ol class="contents">${row.contents.map((entry,i) => `<li><span>${offset+i+1}</span><b>${esc(entry.title || '未命名')}</b><span>${novel ? number(entry.characters)+' 字' : `${number(entry.shots)} 镜头 · ${number(entry.videos)} 视频`}</span></li>`).join('')}</ol>${paging}` : empty('尚无内容','','file')}`;
}

function record(key, r) {
  const lines = [];
  if (key==='ledger') {
    lines.push(['流水号',r.id],['类型',kinds[r.kind]],['状态',statusNames[r.status]],['变动积分',number(r.delta)],['变动后余额',number(r.balanceAfter)]);
    if (r.kind==='model') lines.push(['模型',r.model],['用途',actionName(r.action)],['预留积分',number(r.reserved)],['输入 / 输出',r.tokens ? `${number(r.tokens.input)} / ${number(r.tokens.output)} tokens` : '—']);
    if (r.kind==='adjustment') lines.push(['经办人',r.adminName],['调整原因',r.reason]);
    if (r.orderId) lines.push(['充值单号',r.orderId]);
    lines.push(['创建时间',viewTime(r.createdAt)],['结算时间',viewTime(r.settledAt)]);
  } else if (key==='orders') {
    lines.push(['订单号',r.id],['渠道',channels[r.channel]],['金额',yuan(r.amountFen)],['积分',r.points],['状态',r.status==='pending'?'待支付':statusNames[r.status]],
      ['交易号',r.transactionId],['创建时间',viewTime(r.createdAt)],['到期时间',viewTime(r.expiresAt)],['支付时间',viewTime(r.paidAt)]);
  } else if (key==='activity') {
    lines.push(['记录编号',r.id],['操作时间',viewTime(r.createdAt)],['分类',categories[r.kind]],['操作',r.action],['操作对象',r.targetName],
      ['详情',r.detail],['结果',`${r.status<400?'成功':'失败'} · HTTP ${r.status}`]);
  } else {
    lines.push(['任务编号',r.id],['作品名称',r.title],['类型',categories[r.kind]],['任务',actionName(r.action)],['状态',statusNames[r.status]||r.status],['更新时间',viewTime(r.updatedAt)]);
  }
  return `<div class="record-user">${userLink(r)}</div>${fields(lines)}
    <div class="shortcuts">
      ${r.targetId ? `<button data-user="${esc(r.targetId)}" class="deep">${icon('person')}查看操作对象${icon('chevron-right')}</button>`:''}
      ${r.userId ? deepLink(key,r.userId,'该用户的'+sections[key][0]) : ''}
      ${key==='jobs' ? `<button data-work="${r.kind==='novel'?'novels':'dramas'}" data-owner="${esc(r.userId)}" data-book="${esc(r.bookId)}" class="deep">${icon('file')}查看作品${icon('chevron-right')}</button>` : ''}
      ${r.orderId ? deepLink('orders',r.userId,'关联订单','&amp;q='+encodeURIComponent(r.orderId)) : ''}
      ${key==='orders' && r.status==='paid' ? deepLink('ledger',r.userId,'关联流水','&amp;q='+encodeURIComponent(r.id)) : ''}
    </div>`;
}

function units(value) {
  const [integer,fraction=''] = value.replace(/^-/,'').split('.');
  return BigInt(integer+fraction.padEnd(7,'0')) * (value.startsWith('-') ? -1n : 1n);
}
function decimal(value) {
  const digits = String(value < 0n ? -value : value).padStart(8,'0');
  return (value<0n?'-':'')+digits.slice(0,-7)+('.'+digits.slice(-7)).replace(/0+$/,'').replace(/\.$/,'');
}

export function panels(me, refresh) {
  const drawer = $('drawer'), modal = $('modal');
  let active, requestId = 0, searchController, timer;
  const dismiss = el => {
    if (el===drawer) { requestId++; active = null; }
    if (el===modal) { clearTimeout(timer); searchController?.abort(); }
    el.close();
  };
  for (const el of [drawer,modal]) {
    el.oncancel = e => {
      e.preventDefault();
      if (!el.querySelector('[aria-busy=true]')) dismiss(el);
    };
    el.onclick = e => {
      if (el.querySelector('[aria-busy=true]')) return;
      if (e.target===el || e.target.closest('[data-action="close"],a[href^="#"]')) dismiss(el);
    };
  }
  function show(el, title, markup) {
    const key = el.id;
    el.innerHTML = `<div class="panel">${dialogFrame(key,title,markup)}</div>`;
    if (!el.open) el.showModal();
    el.scrollTop = 0;
  }
  async function details(key, row, adjust = false, page = 1) {
    if (modal.open) dismiss(modal);
    const seq = ++requestId;
    active = null;
    const draw = html => show(drawer,titles[key],`<div class="panel-body">${html}</div>`);
    if (key==='users' || key==='novels' || key==='dramas') {
      draw(loading);
      try {
        const user = key==='users';
        const data = await api(user ? '/users/'+encodeURIComponent(row.id) : `/${key}/${encodeURIComponent(row.userId)}?bookId=${encodeURIComponent(row.id)}&page=${page}`);
        if (seq!==requestId) return;
        if (user) active = data;
        draw(user ? profile(data,me) : work(key,data,page));
        for (const b of drawer.querySelectorAll('[data-directory]')) b.onclick = () => details(key,row,false,Number(b.dataset.directory));
        if (!user && page>1) drawer.querySelector('.directory-heading').scrollIntoView({block:'start'});
        if (adjust && data.id!==me.id && !data.isSuperAdmin) edit('points');
      } catch (error) {
        if (seq===requestId) draw(empty(errorMessage(error),'','file'));
      }
    } else draw(record(key,row));
  }
  function edit(action) {
    const user = active;
    if (!user) return;
    const points = action==='points', note = action==='note', disabled = action==='status' && !user.disabled;
    const title = { points:'调整积分', note:'编辑内部备注', status:disabled?'停用账号':'启用账号', sessions:'撤销全部会话' }[action];
    const help = { sessions:'该账号将在所有设备上退出，之后仍可重新登录。', status:disabled?'该用户将被强制退出，无法再次登录。已提交的任务仍可能继续运行。':'该用户将可以重新登录，原有会话不会恢复。' };
    const label = points ? '确认发放' : note ? '保存备注' : '确认'+title;
    show(modal,title,`<form class="panel-body" id="edit-user">
      <div class="profile">${avatar(user.name)}<strong>${esc(user.name)}</strong>${points ? `<span>可用 ${number(user.available)} 积分</span>`:''}</div>
      ${points ? `<div class="switch choice"><label><input name="sign" type="radio" value="+" checked>发放积分</label><label><input name="sign" type="radio" value="-">扣减积分</label></div>
        <label>积分数量<input name="amount" inputmode="decimal" required autocomplete="off" maxlength="15" placeholder="最多 100 万，支持 7 位小数"></label>
        <div class="presets">${[10,50,100,500].map(n=>`<button type="button" data-value="${n}">${n}</button>`).join('')}</div>
        <p id="estimate" aria-live="polite"></p>` : !note ? `<p class="note">${help[action]}</p>` : ''}
      <label>${note?'内部备注':'操作原因'}<textarea name="reason" rows="3" maxlength="${note?500:200}" placeholder="${note?'仅管理员可见，留空可清除':'必填，保存至操作日志'}" ${note?'':'required'}>${note?esc(user.note):''}</textarea></label>
      <p role="alert"></p>
      <div class="panel-foot">${button('close','取消')}<button type="submit" class="btn ${disabled||action==='sessions'?'destructive':'primary'}">${label}</button></div>
    </form>`);
    const form = $('edit-user'), inputs = form.elements, submit = form.querySelector('[type=submit]');
    const alert = form.querySelector('[role=alert]');
    const estimate = () => {
      const minus = inputs.sign.value==='-';
      const amount = inputs.amount.value.trim();
      submit.textContent = minus ? '确认扣减' : '确认发放';
      submit.className = 'btn '+(minus?'destructive':'primary');
      const valid = /^(?:0|[1-9]\d{0,6})(?:\.\d{1,7})?$/.test(amount) && units(amount)>0n && units(amount)<=10000000000000n;
      const next = valid && units(user.available) + (minus?-1n:1n)*units(amount);
      const over = minus && valid && next<0n;
      $('estimate').textContent = !amount ? '' : !valid ? '请输入有效积分数量。' : over ? '可用积分不足，不能扣减预留积分。' : '预计调整后可用 '+number(decimal(next))+' 积分';
      submit.disabled = !valid || over;
    };
    (points ? inputs.amount : inputs.reason).focus();
    if (points) {
      estimate();
      form.oninput = estimate;
      form.onclick = e => {
        if (e.target.dataset.value) {
          inputs.amount.value = e.target.dataset.value;
          estimate();
        }
      };
    }
    // Keep the same key for a retry after a lost response.
    let operationId = crypto.randomUUID();
    form.onsubmit = async e => {
      e.preventDefault();
      if (submit.disabled) return;
      const reason = inputs.reason.value.trim();
      if (!note && !reason) { alert.textContent = '请填写操作原因。'; return; }
      const body = note ? {note:reason} : {reason};
      if (points) body.delta = (inputs.sign.value==='-'?'-':'')+inputs.amount.value.trim();
      if (action==='status') body.disabled = disabled;
      form.setAttribute('aria-busy','true');
      const controls = [...modal.querySelectorAll('button,input,textarea')];
      controls.forEach(el=>el.disabled=true);
      alert.textContent = '正在保存…';
      try {
        const result = await api('/users/'+user.id+'/'+action, {method:'POST',body:{...body,operationId}});
        dismiss(modal);
        toast(points ? '调整成功，可用积分 '+number(result.available) : title+'成功');
        refresh();
        if (drawer.open) await details('users',user);
      } catch(error) {
        if (error.status>=400 && error.status<500 && error.status!==409) operationId=crypto.randomUUID();
        alert.textContent = errorMessage(error);
        form.removeAttribute('aria-busy');
        controls.forEach(el=>el.disabled=false);
      }
    };
  }

  function search(adjustOnly=false) {
    const title = adjustOnly ? '选择要调整积分的用户' : '全局搜索';
    show(modal,title,`<div class="panel-body search-body"><label class="input-search">${icon('search')}<input type="search" maxlength="160" id="keyword" aria-label="搜索" placeholder="${adjustOnly?'输入账号、邮箱或用户编号':'输入用户名、小说名或短剧名'}"></label><div id="hits"></div></div>`);
    const keyword = $('keyword'), hits = $('hits');
    const run = async () => {
      const query = keyword.value.trim();
      const groups = adjustOnly ? ['users'] : ['users','novels','dramas'];
      if (!query && !adjustOnly) {
        hits.innerHTML = `<h4>快速访问</h4><div class="shortcuts">${Object.entries(sections).filter(([k])=>k!=='overview').map(([k,[name,glyph]])=>`<a class="deep" href="#${k}">${icon(glyph)}${name}${icon('chevron-right')}</a>`).join('')}</div>`;
        return;
      }
      const {signal} = searchController = new AbortController();
      hits.innerHTML=loading;
      try {
        const matches = await Promise.all(groups.map(async key => {
          const {items} = await api('/'+key+'?limit='+(adjustOnly?10:4)+'&q='+encodeURIComponent(query),{signal});
          const rows = adjustOnly ? items.filter(r=>r.id!==me.id && !r.isSuperAdmin) : items;
          if (!rows.length) return '';
          return `<h4>${sections[key][0]}</h4>` + rows.map(row=>`<button class="hit" ${key==='users' ?
            `data-${adjustOnly?'adjust':'user'}="${esc(row.id)}"` : `data-work="${key}" data-owner="${esc(row.userId)}" data-book="${esc(row.id)}"`}>
            ${key==='users'?avatar(row.name):icon(sections[key][1])}<b>${esc(key==='users'?row.name:row.title)}</b>
            <span>${key==='users' ? number(row.available)+' 积分' : esc(row.name)}</span>${icon('chevron-right')}</button>`).join('');
        }));
        if (!signal.aborted) hits.innerHTML=matches.join('')||empty('没有找到匹配结果','请尝试其他关键词。');
      } catch(error) {
        if (!signal.aborted) hits.innerHTML=empty(errorMessage(error));
      }
    };
    keyword.oninput = () => {
      clearTimeout(timer);
      searchController?.abort();
      hits.innerHTML=loading;
      timer=setTimeout(run,220);
    };
    keyword.focus();
    run();
  }
  function help() {
    show(modal,'统计与权限说明',`<div class="panel-body guide">
      <h4>统计周期</h4><p>以北京时间划分自然日，含今天。上期为此前相同天数。用户总数、作品分布和任务数为累计或当前值。活跃用户按期间有成功操作的账号去重。</p>
      <h4>积分与充值</h4><p>模型消耗仅统计已结算的实际扣费。个人密钥、本机用量和后台扣减不计入。充值金额按实际支付时间统计。流水展示精确积分，概览保留两位小数。</p>
      <h4>作品与操作</h4><p>仅统计已同步到账号的内容。小说按书籍，短剧按独立改编项目统计。日志自后台启用后记录主要业务操作，省略自动轮询。任务列表展示小说写作记录和各短剧的当前任务。</p>
      <h4>账号权限</h4><p>管理员由服务端授权。禁止调整自己的积分或停用管理员。超级管理员可撤销普通管理员的会话，其他人无法在后台修改超级管理员账号。导出的 CSV 包含当前页，请妥善保管。</p></div>`);
  }
  return {details,edit,search,help,close:()=>{dismiss(modal);dismiss(drawer);}};
}
