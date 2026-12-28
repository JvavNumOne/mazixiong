import { esc, icon, btn, fmt, clock } from './cinema-ui.js';
import { working, cinemaForms, optionsFor } from './cinema-data.js';
import { selectionReport, actionLabels } from './cinema-selection.js';
import { chapterUnit } from '../classics.js';

const pad=n=>String(n).padStart(2,'0');
const disable=state=>state?'disabled':'';
const next=(cmd,title,disabled=false)=>btn(cmd,title+icon('arrow-right'),'primary',disable(disabled));
const tag=(text,color='violet')=>`<span class="badge ${color}">${esc(text)}</span>`;
const frame=(name,desc,action='')=>`<div class="row apart heading"><div><h1>${name}</h1><p>${desc}</p></div>${action}</div>`;
export const formOf=ctx=>ctx.edits.form && ctx.edits.form!=='auto'?ctx.edits.form:ctx.status.outlineReady?ctx.state.outline.detectedForm:'auto';
export const lyrical=form=>['prose','poetry'].includes(form);
const seg=(ctx,b)=>{
  const form=formOf(ctx);
  const unit=form==='poetry'?'节':form==='prose'?'段':chapterUnit(ctx.book);
  return (b.from===b.to?'第 '+b.from:'第 '+b.from+'–'+b.to)+' '+unit;
};
export const formSelect=(value='auto',id='source-form')=>`<select name="formType" id="${id}" aria-label="原文类型">
  ${Object.entries(cinemaForms).map(([key,label])=>`<option value="${key}" ${key===value?'selected':''}>${label}</option>`).join('')}
  </select>`;
export const presets=(minutes,form)=> (lyrical(form)?[3,5,10,15]:[30,60,90,120,180]).map(n=>
  btn('preset:'+n,n+' 分钟','','aria-pressed="'+(minutes===n)+'"')).join('');

export function settingsForm(ctx,mode) {
  const {edits,ui,status:s}=ctx;
  const {minutes,form,direction}=optionsFor(edits);
  const busy=working(ctx.job), plans=mode==='plans', short=lyrical(formOf(ctx));
  const action=plans?'plans':'outline';
  const label=plans?(ctx.state.plans?'按取舍重新生成方案':'生成电影方案'):(s.outlineReady?'重新提炼主线':'提炼主线和取舍');
  return `<form id="settings" class="panel stack outline-settings">
    <div class="row apart"><h2>改编设定</h2>${tag('单部电影 · 16∶9 横屏')}</div>
    <div class="opt-grid"><label>原文类型${formSelect(form)}</label>
      <div class="opt-time"><label for="minutes">目标片长</label><div class="row">
        <div class="choices" id="time-presets">${presets(minutes,formOf(ctx))}</div>
        <label class="row"><input required id="minutes" name="minutes" class="number" type="number" min="2" max="240" value="${minutes}"> 分钟</label>
      </div></div></div>
    <label>改编要求<textarea id="direction" name="direction" rows="3" maxlength="3000" placeholder="${short?'例如，以渡口的光线变化串联回忆，保留原文留白，少用旁白。':'例如，保留原作的起点和结局，压缩重复情节。也可以指定必须保留的段落、意象或人物。'}">${esc(direction)}</textarea></label>
    <div class="row apart"><small>2–240 分钟 · ${plans?'按已确认的取舍生成两份方案':'自动识别会根据原文选择叙事或抒情结构'}</small>
      <div class="row">${ui.settings?btn('settings','取消','quiet'):''}
      ${btn('save-options','保存设定','subtle',disable(busy))}
      ${!s.ready&&!plans&&s.total?next('run:read','开始原文解析',busy):next('run:'+action,label,busy||!s.ready||(plans&&!s.selectionReady))}</div>
    </div></form>`;
}

function noRead(ctx) {
  return `<section class="panel empty"><div class="glyph">${icon('book-open-text')}</div>
    <h2>先完成原文解析</h2><p>从正文提取可回查的段落，再按文体和片长进行改编。已读的内容可以复用。</p>
    ${next('go:overview','查看原文和解析进度')}</section>`;
}
export function planStep(ctx,overview=false){
  const s=ctx.status;
  if(!s.ready)return '';
  const o=ctx.state.outline;
  const stage=!s.outlineReady?'outline':s.selectionReady&&overview?'plans':'selection';
  const label=!s.outlineReady?(o?'更新核心主线':'提炼核心主线'):s.selectionReady?(overview?'查看电影方案':'已确认取舍'):'核对剧情取舍';
  const text=!s.outlineReady?(s.plansReady?'可从当前方案提炼主线。原有方案会保留，仍能继续分场。':'确定改编重点，按目标片长选择要保留的内容。'):
    '共 '+o.beats.length+' 段 · '+(s.selectionReady?'按已确认的取舍改编':'已提炼主线，确认取舍后即可生成新方案');
  if (overview && !s.outlineReady && !s.plansReady) return '';
  return `<div class="path-row"><span class="path-mark">${icon('blend')}</span><div class="grow"><strong>主线与取舍</strong><p>${text}</p></div>
    ${btn('go:'+stage,label+icon('chevron-right'),'text-btn')}</div>`;
}

// The curve is decorative. Only the strip on the selection page represents
// actual time, measured against the current edit, to the second.
function horizon(){
  return `<svg class="story-art" viewBox="0 0 520 200" aria-hidden="true" preserveAspectRatio="xMaxYMid slice">
    <defs><linearGradient id="oa" x1="0%" y1="0%" x2="100%" y2="80%"><stop stop-color="#ffa9cb"/><stop offset="1" stop-color="#9e89fa"/></linearGradient>
      <linearGradient id="os" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#ffe0b3"/><stop offset="1" stop-color="#fb91ac"/></linearGradient></defs>
    <circle cx="368" cy="86" r="68" stroke="#ffd8ce" stroke-opacity=".24" fill="none"/>
    <circle cx="368" cy="86" r="53" fill="url(#os)"/>
    <path d="M0 134 67 96 107 117 176 64 241 93 258 85 310 113 349 80 363 86 388 65 448 114 520 68 V200H0" fill="#805487"/>
    <path d="M0 114 145 78 226 114 297 96 348 122 437 78 483 88 520 72V200H0" fill="#563f6a"/>
    <path d="M0 120 93 70 180 110 242 125 305 110 401 137 520 90V200H0" fill="#362d51"/>
    <path d="M0 127 97 111 184 149 256 124 357 153 488 104 520 116V200H0" fill="#221f39"/>
    <g fill="none" stroke="url(#oa)" stroke-linecap="round">${Array.from({length:9},(_,i)=>
      `<path d="M0 ${146+i*7}C156 ${52+i*14} 224 ${235+i*3} 384 ${146+i*5} S521 ${162+i*10} 540 110" opacity="${.56-i*.05}"/>`).join('')}</g>
    <g fill="#ffe5cf"><circle cx="195" cy="30" r="1.5"/><circle cx="250" cy="53" r="1"/><circle cx="467" cy="37" r="2"/></g>
    </svg>`;
}
export function outlinePage(ctx){
  const {status:s,state,edits,ui}=ctx;
  const o=state.outline, busy=working(ctx.job), current=s.outlineReady;
  const form=formOf(ctx), poetic=lyrical(form);
  const heading=frame('核心主线','先确定这部作品要表达什么，再决定哪些内容进入电影。',
    current?btn('settings',icon('settings-2')+'改编设定','subtle',disable(busy)):'');
  if(!s.ready)return heading+noRead(ctx)+settingsForm(ctx,'outline');
  const existing=s.plansReady&&state.plans?.[edits.planIndex||0];
  const summary=existing?.logline||state.summary;
  const title=current?o.protagonist:ctx.book.title;
  const hero=`<section class="story-hero">${horizon()}<div class="story-hero-copy">
    <div class="kicker"><span></span>${current?(poetic?'观察视角':'核心视角'):existing?'当前电影方案 · '+esc(existing.title):'原文已解析'} · ${esc(cinemaForms[form])} · ${optionsFor(edits).minutes} 分钟</div>
    <h2>${esc(title)}</h2><p>${esc(current?o.goal:(summary||'').slice(0,145)+((summary||'').length>145?'…':''))}</p>
    <div class="row">${current?next('go:selection','查看剧情取舍'):btn('summary','查看完整梗概'+icon('chevron-right'),'glass')}
    ${existing?btn('go:plans','已有方案','glass'):''}</div></div></section>`;
  if(!current)return heading+hero+(o?'<p class="alert">原文或文体已更新，请重新提炼主线。</p>':'')+settingsForm(ctx,'outline');
  const labels=poetic?['意象对照','情感分量','情绪变化','收束与余韵']:['核心冲突','选择与代价','变化过程','结局落点'];
  const details=[o.conflict,o.stakes,o.arc,o.ending].map((v,i)=>
    `<div><span>${pad(i+1)}</span><h3>${labels[i]}</h3><p>${esc(v)}</p></div>`).join('');
  const changed=(o.direction||'')!==(edits.direction||'') || o.minutes!==(edits.minutes||90);
  return heading+hero+(ui.settings?settingsForm(ctx,'outline'):'')+
    (changed?'<p class="alert">目标片长或改编要求有调整。取舍表已按新时长配平，需要重新选材时可在「改编设定」中重新提炼。</p>':'')+
    `<section class="panel stack"><div class="row apart"><h2>${poetic?'意象与情绪':'主线脉络'}</h2>
      ${btn('summary','核对原文梗概'+icon('book-open'),'text-btn')}</div><div class="story-points">${details}</div>
      <div class="row apart foot"><small>已划分 ${o.beats.length} 个段落 · 每段都能回查原文</small>${next('go:selection',s.selectionReady?'查看已确认的取舍':'核对剧情取舍')}</div></section>`;
}


export function reviewFor(ctx){
  const o=ctx.state.outline;
  if(!ctx.status.outlineReady)throw Error('请先提炼当前作品的主线。');
  return selectionReport(o,ctx.edits.selection,ctx.edits.minutes||90);
}
const badgeAction=b=>`<span class="beat-badge" data-treatment="${b.action}">${actionLabels[b.action]}</span>`;
const pick=(b,html,cls='text-btn')=>btn('pick-beat:'+b.number,html,cls);
const count=(list,action)=>list.filter(b=>b.action===action).length;
function durationStrip(ctx,report){
  const {beats,totalSeconds,targetSeconds}=report;
  const active=beats.filter(b=>b.seconds);
  const locked=beats.filter(b=>b.locked).length;
  const label=totalSeconds===targetSeconds?'时长已配平':totalSeconds>targetSeconds?'超出 '+clock(totalSeconds-targetSeconds):'待分配 '+clock(targetSeconds-totalSeconds);
  const bar=active.map(b=>`<button type="button" data-cmd="pick-beat:${b.number}" data-treatment="${b.action}" style="flex-grow:${b.seconds}"
    title="${esc(b.title)} · ${clock(b.seconds)}" aria-label="定位第 ${b.number} 段，${esc(b.title)}，${b.seconds} 秒"
    class="ribbon-item">${b.locked?icon('lock'):''}</button>`).join('');
  return `<section class="panel time-board"><div class="row apart">
    <div class="row time-total"><h2>全片配时</h2><strong>${clock(totalSeconds)}</strong><small>/ ${clock(targetSeconds)}</small>
    ${tag(label,totalSeconds===targetSeconds?'mint':'gold')}</div>
    <div class="row"><small>${locked} 段必留 · ${count(beats,'drop')} 段删减</small>${btn('runtime','调整片长'+icon('sliders-horizontal'),'text-btn',disable(working(ctx.job)))}</div></div>
    <div class="time-strip">${bar}</div><div class="time-key">${Object.entries(actionLabels).map(([k,title])=>`<span data-treatment="${k}"><i></i>${title} <b>${count(beats,k)}</b></span>`).join('')}
    <small>合并时长计入目标片段</small></div></section>`;
}
function continuity(issues){
  if(!issues.length)return `<div class="continuity clear">${icon('circle-check')}未发现断开的前后依赖</div>`;
  const blocks=issues.filter(x=>x.blocking);
  return `<details class="continuity" ${blocks.length?'open':''}><summary>${icon('triangle-alert')}衔接检查 · ${blocks.length?blocks.length+' 项需修正，':''}${issues.length-blocks.length} 项建议复核<span>${icon('chevron-right')}</span></summary>
    ${issues.map(({number,blocking,message})=>`<div class="issue-line">${tag(blocking?'需修正':'建议','gold')}<p>${esc(message)}</p>
      ${number?btn('pick-beat:'+number,'第 '+number+' 段'+icon('chevron-right'),'text-btn'):''}</div>`).join('')}</details>`;
}
export function selectionPage(ctx){
  const {ui,status:s,state,job,edits}=ctx;
  const start=frame('剧情取舍','保留原文的关键段落，分配银幕时间，检查前后的衔接。');
  if(!s.ready)return start+noRead(ctx);
  if(!s.outlineReady)return start+`<section class="panel empty"><div class="glyph">${icon('blend')}</div>
    <h2>先提炼核心主线</h2><p>从原文中找出关键段落和它们的联系，再逐段核对取舍建议。</p>
    ${next('go:outline','查看核心主线')}</section>`;
  const report=reviewFor(ctx), {beats,issues}=report;
  const busy=working(job), confirmed=s.selectionReady;
  const disabled=disable(busy);
  const filter=ui.treatment||'all';
  const rows=beats.filter(b=>filter==='all'||(filter==='locked'?b.locked:filter===b.action));
  const b=rows.find(v=>v.number===ui.picked)||rows[0];
  const check=issues.some(r=>r.blocking);
  const buttons=`<div class="row">${btn('go:outline',icon('chevron-left')+'主线','quiet')}
    ${confirmed?next('go:plans','查看电影方案'):next('approve','确认取舍',busy||check)}</div>`;
  const title=frame('剧情取舍',esc(ctx.book.title)+' · '+beats.length+' 段 · '+(confirmed?'取舍已确认':edits.selection?'草稿已保存':'按原文顺序排列'),buttons);
  const tabs=[['all','全部'],['locked','必留'],...Object.entries(actionLabels)];
  const nav=`<div class="row apart beat-filters"><div class="row">${tabs.map(([key,label])=>btn('treatment:'+key,label,'','aria-pressed="'+(filter===key)+'"')).join('')}</div>
    ${edits.selection&&Object.keys(edits.selection.changes).length?btn('reset-selection',icon('rotate-ccw')+'恢复建议','quiet',disabled):''}</div>`;
  const rowsHtml=rows.map(row=>{
    const flag=issues.some(i=>i.number===row.number);
    return btn('pick-beat:'+row.number,`<span class="serial">${pad(row.number)}</span>
      <span class="part-copy"><strong>${esc(row.title)}</strong><small>${seg(ctx,row)} ${row.locked?icon('lock')+' 必留':''}${flag?icon('triangle-alert'):''}</small></span>
      ${badgeAction(row)}<span class="stamp">${row.seconds?clock(row.seconds):'—'}</span>`,
      'beat-row','aria-pressed="'+(row===b)+'"');
  }).join('');
  const top=title+durationStrip(ctx,report)+continuity(issues)+nav;
  if(!b)return top+`<section class="panel empty"><h2>没有符合条件的段落</h2>${btn('treatment:all','查看全部','subtle')}</section>`;
  const original=state.outline.beats.find(item=>item.number===b.number);
  const merging=beats.find(item=>item.number===b.mergeInto);
  const changes=edits.selection?.changes[b.number];
  const advice=issues.filter(i=>i.number===b.number);
  const control=`<section class="panel beat-inspector" aria-label="段落详情">
    <div class="row apart"><span class="serial">第 ${pad(b.number)} 段</span>
      ${btn('pin:'+b.number,icon(b.locked?'lock':'unlock')+(b.locked?'已设必留':'设为必留'),'pin','aria-pressed="'+b.locked+'" '+disabled)}
    </div>
    <h2>${esc(b.title)}</h2>
    <div class="row source-line">${btn('basis:'+b.number,icon('book-open')+seg(ctx,b)+' · 原文','text-btn')}
    ${b.seconds?btn('timing:'+b.number,icon('pen-line')+clock(b.seconds)+(b.fixed?' 固定':' 自动'),'text-btn',disabled):tag('不占用时长')}</div>
    <p>${esc(b.summary)}</p>
    <div class="beat-actions" role="group" aria-label="取舍方式">${Object.entries(actionLabels).map(([key,label])=>
      btn('change-beat:'+b.number+':'+key,label,'','data-treatment="'+key+'" aria-pressed="'+(key===b.action)+'" '+disable(busy||(b.locked&&['drop','merge'].includes(key))))).join('')}</div>
    ${b.action==='merge'?btn('change-beat:'+b.number+':merge','合并到 '+esc(merging?.title||'请选择目标段落')+icon('chevron-right'),'text-btn',disabled):''}
    <div class="rationale"><strong>${icon('sparkles')}原建议 · ${actionLabels[original.action]}</strong>
    <p>${esc(b.reason)}</p>
    <strong>${icon('combine')}衔接建议</strong><p>${esc(b.repair)}</p></div>
    ${b.dependsOn?.length?`<div class="row"><small>前文铺垫</small>${b.dependsOn.map(n=>beats.find(t=>t.number===n)).filter(Boolean).map(r=>pick(r,esc(r.title),'chip')).join('')}</div>`:''}
    ${advice.map(i=>`<div class="alert">${esc(i.message)}</div>`).join('')}
    ${b.note?`<p class="author-note">${esc(b.note)}</p>`:''}
    <div class="row apart foot">${btn('timing:'+b.number,icon('pen-line')+'时长和备注','subtle',disabled)}${changes?btn('revert-beat:'+b.number,'恢复本段建议','quiet',disabled):'<small>修改自动保存</small>'}</div>
    </section>`;
  return top+`<div class="beat-desk"><section class="panel beat-panel">
    <div class="beat-cap"><strong>段落清单</strong><small>${rows.length} 段</small></div>
    <div class="beat-list">${rowsHtml}</div></section>${control}</div>`;
}
