import { $, esc, icon, number, yuan } from './ui.js';

const colors = ['#6857ec','#13b8a6','#ff9945','#458af6'];
const sum = (values, key) => values.reduce((n,row) => n + Number(row[key]), 0);
const short = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 2});
function compact(n) {
  if (n > 0 && n < 0.01) return '<0.01';
  if (n >= 1e8) return short.format(n / 1e8) + ' 亿';
  if (n >= 1e5) return short.format(n / 1e4) + ' 万';
  return short.format(n);
}

function curve(pts) {
  const start = pts[0];
  return `M${start}` + pts.slice(1).map(([x,y], i) => {
    const [px,py] = pts[i];
    const w = (x-px)*.45;
    return `C${px+w},${py} ${x-w},${y} ${x},${y}`;
  }).join(' ');
}
function series(id, pts, fillY, color, stroke, opacity) {
  const path = curve(pts);
  return `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${color}" stop-opacity="${opacity}"/><stop offset="1" stop-color="${color}" stop-opacity=".012"/></linearGradient></defs>
    <path d="${path}L${pts.at(-1)[0]},${fillY}H${pts[0][0]}Z" fill="url(#${id})"/>
    <path d="${path}" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linejoin="round" stroke-linecap="round"/>`;
}

function spark(values, i) {
  const scale = (Math.max(...values) - Math.min(...values)) || 1;
  const pts = values.map((v,j) => [1+j*93/(values.length-1), 32-29*(v-Math.min(...values))/scale]);
  return `<svg class="spark" viewBox="0 0 96 44" aria-hidden="true">${series('spark'+i,pts,44,colors[i],2,.22)}</svg>`;
}

function metric(data, key, label, glyph, link, i) {
  const values = data.trend.map(row => Number(row[key === 'users' ? 'newUsers' : key]));
  let running = data.users - sum(data.trend, 'newUsers');
  const trend = key === 'users' ? values.map(n => running += n) : values;
  const value = Number(data[key]), prev = Number(data.previous[key]);
  const diff = prev ? (value-prev) * 100 / prev : 0;
  const delta = !prev && value ? '新增' : diff === 0 ? '持平' :
    `${icon(diff > 0 ? 'arrow-up' : 'arrow-down')}${Math.abs(diff) < 0.1 ? '&lt;0.1' : short.format(Math.round(Math.abs(diff)*10)/10)}%`;
  const money = key === 'revenueFen';
  const exact = money ? yuan(value) : number(data[key]);
  return `<a class="card metric" href="#${link}" title="${label} ${exact}，上期 ${money ? yuan(prev) : number(data.previous[key])}">
    <div class="metric-name"><span class="tile ${['indigo','green','amber','blue'][i]}">${icon(glyph)}</span>${label}</div>
    <strong>${money ? '<small>¥</small>' : ''}${esc(compact(money ? value / 100 : value))}</strong>
    <div class="compare">较上期 <b class="${diff < 0 ? 'negative' : diff || value && !prev ? 'positive' : ''}">${delta}</b></div>
    ${spark(trend,i)}</a>`;
}

export const periodOptions = days => `<label class="period btn">${icon('calendar')}<select aria-label="统计周期" id="days">${[7,14,30].map(d => `<option value="${d}" ${days===d?'selected':''}>近 ${d} 天</option>`).join('')}</select>${icon('chevron-down')}</label>`;
export function dashboard(data) {
  const start = data.trend[0].date;
  const range = `from=${start}&amp;to=${data.trend.at(-1).date}`;
  const total = data.novels + data.dramas;
  const percent = total ? Math.round(1000*data.novels/total)/10 : 0;
  const gap = data.novels && data.dramas ? Math.min(1,percent/2,(100-percent)/2) : 0;
  const ring = (color, ratio, offset) => `<circle cx="92" cy="92" r="77" fill="none" stroke="${color}" stroke-width="19" pathLength="100" stroke-dasharray="${ratio-gap} 100" stroke-dashoffset="-${offset+gap/2}" transform="rotate(-90 92 92)"/>`;
  const share = (key, label, count, ratio, color) => `<a href="#${key}"><span class="dot" style="--dot:${color}"></span>${label}<b>${number(count)}</b><span>${short.format(ratio)}%</span>${icon('chevron-right')}</a>`;
  return `<section class="metrics">
    ${metric(data,'users','用户总数','people','users',0)}
    ${metric(data,'activeUsers','活跃用户','active','activity?status=success&amp;'+range,1)}
    ${metric(data,'consumed','消耗积分','layers','ledger?kind=model&amp;status=settled&amp;'+range,2)}
    ${metric(data,'revenueFen','充值金额','yen','orders?status=paid&amp;'+range,3)}
  </section>
  <section class="charts">
    <div class="card trend">
      <div class="block-head"><h2>数据趋势</h2><div class="switch"><button data-trend="users">用户</button><button data-trend="points">积分</button></div></div>
      <div id="legend"></div>
      <div id="plot" tabindex="0" role="group" aria-label="每日趋势，使用左右方向键浏览"></div>
    </div>
    <div class="card shares">
      <div class="block-head"><h2>作品分布</h2><span class="subtle">全部作品</span></div>
      <div class="ring"><svg viewBox="0 0 184 184" aria-hidden="true">${total ? ring(colors[0],percent,0)+ring(colors[2],100-percent,percent) : ring('#eff0f6',100,0)}</svg>
      <div><strong>${number(total)}</strong><span>作品总数</span></div></div>
      <div class="share-list">${share('novels','小说',data.novels,percent,colors[0])}${share('dramas','短剧',data.dramas,total ? 100-percent : 0,colors[2])}</div>
    </div>
  </section>`;
}

const seriesNames = { activeUsers:'活跃用户', newUsers:'新增用户', consumed:'消耗积分', recharged:'充值积分' };
export function mountPlot(data, mode, onMode) {
  const plot = $('plot');
  const allFields = mode === 'users' ? ['activeUsers','newUsers'] : ['consumed','recharged'];
  let fields = allFields;
  const color = field => colors[allFields.indexOf(field)];
  const format = date => date.slice(5).replace('-','/');
  function paint() {
    const {width, height} = plot.getBoundingClientRect();
    const minHeight = height - 30;
    const rawMax = Math.max(...data.trend.flatMap(row => fields.map(f => Number(row[f]))));
    const basis = 10 ** Math.floor(Math.log10((rawMax || 4)/4));
    const step = Math.max(mode === 'users' ? 1 : .0000001, [1,1.5,2,2.5,3,4,5,6,8,10].find(s => s * basis * 4 >= rawMax)*basis);
    const max = (mode === 'users' ? Math.ceil(step) : step) * 4;
    const axis = n => n<1 ? number(n) : compact(n);
    const left = Math.max(28, axis(max/4).length*7+11, axis(max).length*7+11);
    const x = i => left + (width-left-18)*i/(data.trend.length-1);
    const y = n => minHeight-(minHeight-12)*n/max;
    const interval = Math.ceil((data.trend.length-1)/Math.max(2, Math.floor((width-left)/58)));
    plot.innerHTML = `<svg width="100%" height="100%" aria-hidden="true">
      ${Array.from({length:5},(_,i)=>`<text x="0" y="${y(i*max/4)+4}">${esc(axis(i*max/4))}</text>
        <line x1="${left}" x2="${width-18}" y1="${y(i*max/4)}" y2="${y(i*max/4)}" stroke="#e7e9f2" stroke-dasharray="4 4"/>`).join('')}
      ${data.trend.map((item,i) => i === data.trend.length-1 || (i%interval===0 && data.trend.length-1-i >= interval)
        ? `<text x="${x(i)}" y="${height-4}" text-anchor="middle">${format(item.date)}</text>` : '').join('')}
      ${fields.map((f,i) => series('area'+i,data.trend.map((row,j) => [x(j),y(row[f])]),minHeight,color(f),2.6,.15)).join('')}
      <g class="cursor"></g></svg>
      <div class="tooltip" aria-live="polite" hidden></div>`;
    const cursor = plot.querySelector('.cursor'), tip = plot.querySelector('.tooltip');
    let index = data.trend.length-1;
    const hide = () => { cursor.replaceChildren(); tip.hidden = true; };
    function inspect(i) {
      index = Math.min(data.trend.length-1,Math.max(0,i));
      const row = data.trend[index];
      cursor.innerHTML = `<path d="M${x(index)},10V${minHeight}" stroke="#aab0c2" stroke-dasharray="4 3"/>` +
        fields.map(f=>`<circle cx="${x(index)}" cy="${y(row[f])}" r="4.5" stroke-width="2" stroke="#fff" fill="${color(f)}"/>`).join('');
      tip.hidden = false;
      tip.innerHTML = `<b>${esc(row.date)}</b>` + fields.map(f => `<div><span class="dot" style="--dot:${color(f)}"></span>${seriesNames[f]}<b>${number(row[f])}</b></div>`).join('');
      tip.style.left = Math.max(0, x(index)+tip.offsetWidth+12 > width ? x(index)-tip.offsetWidth-12 : x(index)+12)+'px';
    }
    plot.onpointermove = e => inspect(Math.round((e.clientX-plot.getBoundingClientRect().left-left)/(x(1)-left)));
    plot.onpointerdown = plot.onpointermove;
    plot.onpointerleave = plot.onblur = hide;
    plot.onkeydown = e => {
      if (['ArrowLeft','ArrowRight'].includes(e.key)) {
        e.preventDefault();
        inspect(index + (e.key==='ArrowLeft' ? -1 : 1));
      } else if (e.key==='Escape') hide();
    };
  }
  $('legend').innerHTML = fields.map(f => `<button data-field="${f}" aria-pressed="true" title="显示或隐藏${seriesNames[f]}"><i class="dot" style="--dot:${color(f)}"></i>${seriesNames[f]}</button>`).join('');
  const toggles = $('legend').querySelectorAll('button');
  for (const b of toggles) b.onclick = () => {
    const field = b.dataset.field;
    fields = fields.includes(field) ? allFields.filter(f => f!==field) : allFields;
    for (const t of toggles) t.setAttribute('aria-pressed',String(fields.includes(t.dataset.field)));
    paint();
  };
  for (const b of document.querySelectorAll('[data-trend]')) {
    b.setAttribute('aria-pressed',String(b.dataset.trend===mode));
    b.onclick = () => onMode(b.dataset.trend);
  }
  const observer = new ResizeObserver(paint);
  observer.observe(plot);
  return () => observer.disconnect();
}
