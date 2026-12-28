import { request } from '../cloud.js';
import { $, api, avatar, button, empty, errorMessage, esc, icon, loading, number, roleName, sections, toast } from './ui.js';
import { dashboard, mountPlot, periodOptions } from './charts.js';
import { listPage, table, download } from './lists.js';
import { panels } from './details.js';
import bear from './bear.svg?url';

const app = $('app');
const brand = `<a class="brand" href="#overview" aria-label="码字熊运营后台"><img alt="" src="/assets/mark.svg"><strong>码字熊</strong><span>管理端</span></a>`;
const illustration = `<img class="bear" alt="" src="${bear}">`;

async function logout() {
  try {
    await request('/api/v1/auth/logout',{method:'POST',body:{}});
    location.reload();
  } catch(error) {
    if (error.status===401) location.reload();
    else toast(errorMessage(error));
  }
}
async function init() {
  try {
    const session = await request('/api/v1/session');
    if (!session?.online) throw new Error('请从码字熊账号版访问运营后台。');
    if (session.user?.isAdmin) return start(session.user);
    const denied = !!session.user;
    app.innerHTML = `<div class="access">
      <section class="card">${brand}${illustration}<h1>${denied?'需要管理员权限':'登录运营后台'}</h1>
        ${denied ? `<p>当前账号 ${esc(session.user.username||session.user.email)} 无权访问后台。请联系部署管理员授权，或切换账号。</p>
        <button class="btn primary" id="logout">退出并切换账号</button>` : `<form id="login">
          <label>账号<input name="username" autocomplete="username" placeholder="输入管理员账号" required maxlength="128"></label>
          <label>密码<input type="password" name="password" autocomplete="current-password" placeholder="输入登录密码" required></label>
          <p role="alert"></p>
          <button class="btn primary">登录${icon('arrow-right')}</button></form>
          ${session.oidcEnabled?'<a href="/api/v1/auth/login" class="link">使用工作账号登录</a>':''}`}
        <a href="/" class="link">${icon('arrow-left')}返回书房</a>
      </section></div>`;
    if (denied) $('logout').onclick=logout;
    else $('login').onsubmit=async e=>{
      e.preventDefault();
      const form=e.currentTarget, submit=form.querySelector('button');
      const alert=form.querySelector('[role=alert]');
      if (submit.disabled) return;
      submit.disabled=true;
      alert.textContent='';
      try {
        await request('/api/v1/auth/login',{method:'POST',body:Object.fromEntries(new FormData(form))});
        location.reload();
      } catch(error) {
        alert.textContent=errorMessage(error);
        submit.disabled=false;
      }
    };
  } catch(error) {
    app.innerHTML=`<div class="access"><section class="card">${brand}${illustration}<h1>暂时无法连接后台</h1><p>${error.status===404?'请从码字熊账号版访问。':esc(errorMessage(error))}</p>
    <button class="btn primary" id="retry">重新连接</button><a class="link" href="/">返回书房</a></section></div>`;
    $('retry').onclick=init;
  }
}

function start(me) {
  const name=me.username||me.email||'管理员';
  const groups = [['工作台',['overview','users','activity']],['积分与支付',['ledger','orders']],['创作与内容',['novels','dramas','jobs']]];
  const toggle=button('navigation','切换侧栏','panel-left','square');
  app.innerHTML=`<aside id="rail">
    ${brand}
    <nav aria-label="后台菜单">${groups.map(([title,keys])=>`<div class="group"><h3>${title}</h3>${keys.map(k=>`<a href="#${k}" data-nav="${k}" title="${sections[k][0]}">${icon(sections[k][1])}<span>${sections[k][0]}</span></a>`).join('')}</div>`).join('')}</nav>
    <div class="rail-base">${illustration}<a href="/" title="返回书房">${icon('arrow-left')}<span>返回书房</span></a></div>
  </aside>
  <button class="scrim" data-action="navigation" aria-label="关闭侧栏"></button>
  <div class="shell">
    <header class="top">
      ${toggle}<i></i><span>运营后台</span>${icon('chevron-right')}<b id="breadcrumb"></b>
      <button class="global" data-action="search" aria-label="全局搜索">${icon('search')}<span>搜索用户或作品</span><kbd>${/Mac/.test(navigator.platform)?'⌘':'Ctrl'} K</kbd></button>
      ${button('help','统计与权限说明','help','square')}<i></i>
      <div class="account"><button data-action="account" aria-expanded="false" aria-controls="account-menu">${avatar(name)}<span>${esc(name)}</span>${icon('chevron-down')}</button>
        <div class="card" id="account-menu" hidden><strong>${esc(name)}</strong><small>${roleName(me)}</small>
          <button data-user="${esc(me.id)}">${icon('person')}我的账号</button><a href="/">${icon('library')}返回书房</a>
          ${button('logout','退出登录','exit','danger')}</div></div>
    </header>
    <main><div id="heading"></div><div id="content"></div></main>
  </div>`;

  let key, query, result, observer, controller, days = 14, mode = 'users';
  const mobile = matchMedia('(max-width: 800px)');
  const page = $('content');
  const dialogs = panels(me, () => load(true));
  const account = show => {
    $('account-menu').hidden=!show;
    document.querySelector('[data-action=account]').setAttribute('aria-expanded',String(show));
  };
  const nav = open => {
    app.classList.toggle('nav-open',open);
    document.querySelector('.shell').inert = open;
    if (open) $('rail').querySelector('[aria-current]')?.focus();
  };
  mobile.onchange=()=>nav(false);
  function navigate(data, replace=false) {
    const params = new URLSearchParams(Object.entries(data).filter(([,value])=>value));
    const hash='#'+key+(params.size?'?'+params:'');
    if (replace) history.replaceState(null,'',hash);
    if (location.hash!==hash) location.hash=hash;
    else load();
  }
  function plot() {
    observer?.();
    observer=mountPlot(result,mode,next=>{ mode=next;plot(); });
  }
  function heading() {
    const overview=key==='overview';
    $('heading').innerHTML=`<h1>${sections[key][0]}</h1>
      <div class="tools">${overview ? periodOptions(days) : button('download','导出本页','download','btn export')}
      ${button('refresh','刷新数据','refresh','btn square')}
      ${['overview','users','ledger'].includes(key)?button('adjust','调整积分','plus','btn primary'):''}</div>`;
    if (overview) $('days').onchange=e=>{days=Number(e.target.value); load(true);};
  }
  async function load(keep = false) {
    const [part,params] = location.hash.slice(1).split('?');
    key = Object.hasOwn(sections,part) ? part : 'overview';
    query = Object.fromEntries([...new URLSearchParams(params)].filter(([k,v])=>v &&
      (['page','limit','q','from','to','kind','status','userId'].includes(k) || (key==='jobs' && k==='bookId'))));
    const overview=key==='overview';
    const title=sections[key][0];
    document.title = title+' · 码字熊运营后台';
    $('breadcrumb').textContent = title;
    for (const link of document.querySelectorAll('[data-nav]')) {
      if (link.dataset.nav===key) link.setAttribute('aria-current','page');
      else link.removeAttribute('aria-current');
    }
    controller?.abort();
    const {signal}=controller=new AbortController();
    if (!keep) {
      observer?.();
      window.scrollTo(0,0);
      page.innerHTML=loading;
    }
    heading();
    const refresh=document.querySelector('[data-action=refresh]');
    refresh.classList.add('busy');
    refresh.disabled=true;
    if (!overview) document.querySelector('.export').disabled=true;
    try {
      const [data, user] = await Promise.all([
        api(overview ? '/overview?days='+days : '/'+key+'?'+new URLSearchParams(query),{signal}),
        !overview && query.userId ? api('/users?limit=1&userId='+encodeURIComponent(query.userId),{signal}).then(d=>d.items[0]) : null,
      ]);
      if (signal.aborted) return;
      result=data;
      if (overview) {
        page.innerHTML = dashboard(data)+`<section class="card recent"><div class="block-head">
          <h2>最新操作</h2><a class="link" href="#activity">查看全部${icon('chevron-right')}</a></div>
          ${table('activity',data.recent,me)}</section>
          <footer class="jobs-foot"><a href="#jobs">${icon('tasks')} 生成任务 ${icon('chevron-right')}</a>
          <a href="#jobs?status=ongoing">进行中 ${number(data.activeJobs)}</a><a href="#jobs?status=abnormal">失败与冲突 ${number(data.failedJobs)}</a>
          <a href="#users?status=disabled">已停用账号 ${number(data.disabledUsers)}</a></footer>`;
        plot();
      } else {
        if (data.page>1 && !data.items.length) return navigate({...query,page:1},true);
        page.innerHTML=listPage(key,data,me,query,user);
        document.querySelector('.export').disabled=!data.items.length;
        $('filters').onsubmit=e=>{
          e.preventDefault();
          const values=Object.fromEntries(new FormData(e.target));
          if (values.from && values.to && values.from>values.to) return toast('结束日期不能早于开始日期。');
          navigate({...values,q:values.q.trim(),userId:query.userId,bookId:query.bookId,limit:query.limit});
        };
        document.querySelector('[name=limit]').onchange=e=>navigate({...query,page:1,limit:e.target.value});
      }
    } catch(error) {
      if (signal.aborted) return;
      page.innerHTML=`<section class="card failure">${empty('加载失败',errorMessage(error),'cloud-check')}${button('refresh','重试','refresh')}${button('reset','重置条件')}</section>`;
    } finally {
      refresh.classList.remove('busy');
      refresh.disabled=false;
    }
  }
  const actions = {
    navigation:()=>mobile.matches ? nav(!app.classList.contains('nav-open')) : app.classList.toggle('compact'),
    account:()=>account($('account-menu').hidden),
    logout, help:dialogs.help, search:()=>dialogs.search(), adjust:()=>dialogs.search(true),
    refresh:()=>load(true), reset:()=>navigate({}), unscope:()=>navigate({...query,userId:null,bookId:null,page:1}),
    unbook:()=>navigate({...query,bookId:null,page:1}),
    download:()=>download(key,result),
  };
  document.addEventListener('click',e=>{
    const el=e.target.closest('button,a');
    if (!e.target.closest('[data-action=account]')) account(false);
    if (!el) return;
    const data=el.dataset;
    if (el.matches('a[href^="#"]')) {
      nav(false);
      if (el.hash===location.hash) load();
    }
    if (data.user || data.adjust) return dialogs.details('users',{id:data.user||data.adjust},!!data.adjust);
    if (data.work) return dialogs.details(data.work,{id:data.book,userId:data.owner});
    if (el.hasAttribute('data-row')) {
      const row=(result.items||result.recent)[Number(el.closest('tr').dataset.index)];
      return dialogs.details(key==='overview'?'activity':key,row);
    }
    if (data.page) return navigate({...query,page:data.page});
    if (['points','note','status','sessions'].includes(data.action)) return dialogs.edit(data.action);
    if (Object.hasOwn(actions,data.action)) actions[data.action]();
  });
  document.addEventListener('keydown',e=>{
    if (e.key==='Escape') { account(false); nav(false); }
    if ((e.metaKey||e.ctrlKey) && e.key.toLowerCase()==='k') {
      e.preventDefault();
      if (!$('modal').open && !$('drawer').open) {nav(false); dialogs.search();}
    }
  });
  window.addEventListener('hashchange',()=>{dialogs.close();load();});
  window.addEventListener('pageshow',e=>{ if (e.persisted) location.reload(); });
  document.addEventListener('visibilitychange',async()=>{
    if (document.hidden) return;
    try {
      const current=await request('/api/v1/session');
      if (!current.user?.isAdmin || current.user.id!==me.id) location.reload();
    } catch { toast('无法验证登录状态，请刷新。'); }
  });
  load();
}
init();
