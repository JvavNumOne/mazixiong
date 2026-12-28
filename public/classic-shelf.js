import { classicHref, classicCount } from './classics.js';

// Four miniature printed jackets. The pictures and type are local, and the
// title/author below are searchable even with images turned off.
const pictures={
  xiyouji:`<circle cx="32" cy="43" r="17" fill="#ffe5a4"/>
    <path d="M0 43 15 41 19 37 34 39 46 42 70 43H0M0 28 19 29 28 32H0" fill="#ffebc2" opacity=".65"/>
    <path d="M0 73 21 51 28 59 44 36 68 71 88 52V120H0Z" fill="#8d503b"/>
    <path d="m0 68 19-12 15 15 25-21 25 19v52H0Z" fill="#533a40"/>
    <path d="M4 93Q25 83 38 86T89 79V121H0Z" fill="#322b38"/>
    <path d="M34 43V34M29 65H39V80H29Z" stroke="#402639" fill="#402639"/>
    <g fill="#402639">${[0,1,2,3,4].map(i=>`<path d="M${26-i} ${44+6*i}q${6+i} 0 ${8+i}-5 2 5 ${8+i} 5l-4 3H${30-i}Z"/>`).join('')}<path d="M31 46H37L39 70H29Z"/></g>
    <path d="M0 96Q22 87 41 92T82 84M18 104Q51 95 84 99" stroke="#ffc584" fill="none" opacity=".62"/>`,
  sanguoyanyi:`<circle cx="32" cy="46" r="19" fill="#f4c68c"/>
    <path d="M0 54 20 69 39 60 71 46 83 60V120H0Z" fill="#444553"/>
    <path d="M0 72 27 65 63 77 80 72V120H0Z" fill="#272e40"/>
    <path d="M8 87H59L51 94H18Z M22 83V46Q31 53 48 50L52 81Q35 77 22 83M18 84 19 60 9 83Z" fill="#181f2f"/>
    <path d="M22 44V88M36 58V87" stroke="#181f2f" stroke-width="2"/>
    <path d="M21 44V32L6 36Z" fill="#ed7a4b"/>
    <path d="M24 54l24 2M24 64l25-1M24 73l26-1M8 96h51m-39 5h29m3-17h22M37 106h18M8 110h26" stroke="#f4c994" opacity=".72"/>`,
  shuihuzhuan:`<circle cx="23" cy="32" r="12" fill="#fff1c9"/>
    <path d="M0 57 19 40 26 44 51 25 82 47V83H0Z" fill="#598481"/>
    <path d="M0 38Q9 60 24 55T60 47L80 45V72H0Z" fill="#2f605d"/>
    <path d="M0 61Q25 53 42 64T80 62V80H0Z" fill="#1f434a"/>
    <path d="M0 70Q25 64 42 70T82 73V120H0Z" fill="#70918c"/>
    <path d="M6 83h32m8-7h25m-50 13h27m-15 5h21M3 72h18m12 28h49" stroke="#ffe9ba" opacity=".67"/>
    <path d="M30 62V24" stroke="#142f35" stroke-width="1.5"/><path d="M30 24Q37 29 52 22L46 36Q39 42 30 37" fill="#a23825"/>
    <path d="M0 84Q24 105 48 102T82 89V120H0Z" fill="#18393a"/>
    <path d="M12 113Q5 90 21 74M7 104Q12 88 2 83M15 110Q13 98 27 93" stroke="#1b3938" stroke-width="2" fill="none"/>`,
  liaozhai:`<circle cx="31" cy="40" r="18" fill="#ffdfa5"/>
    <path d="M0 63Q18 37 50 63T86 60V120H0Z" fill="#604358"/>
    <path d="M0 22Q12 39 14 53T46 71M10 41Q23 27 41 23M21 31L35 33" stroke="#281e33" stroke-width="2.4" fill="none"/>
    <g fill="#db8569"><circle cx="40" cy="22" r="3"/><circle cx="31" cy="23" r="2"/><circle cx="23" cy="29" r="2"/><circle cx="36" cy="32" r="2.3"/><circle cx="13" cy="48" r="3"/></g>
    <path d="M0 80Q20 66 36 76T80 75V120H0Z" fill="#39253f"/>
    <path d="M41 97Q10 108 15 75Q18 87 29 87L36 74 32 63 39 68 47 64 46 73 54 78 45 80 46 93Z" fill="#fce8bf"/>
    <path d="M0 96Q23 104 51 98T82 92V120H0Z" fill="#211c2f"/>`
};
function cover(b) {
  return `<svg viewBox="0 0 80 120" class="classic-cover" aria-hidden="true" focusable="false">
    <rect width="80" height="120" fill="var(--paper)"/>${pictures[b.id]}
    <path d="M0 0H6V120H0Z" opacity=".28"/><path d="M6 0V120" stroke="#fff4d5" opacity=".34"/>
    <rect x="55" y="6" width="19" height="66" fill="#f8e9ca"/>
    <rect x="57" y="8" width="15" height="62" fill="none" stroke="#714d38" stroke-width=".55"/>
    ${Array.from(b.title).map((t,i)=>`<text x="64.5" y="${22+(4-b.title.length)*4+14*i}" font-size="12" text-anchor="middle" font-weight="bold" fill="#29212a">${t}</text>`).join('')}
    <rect x="61.5" y="64.8" height="3" width="6" fill="#a5322c"/></svg>`;
}

// Only the fixed public edition manifest is rendered here.
export function classicShelf(entries,books=[],separateTab=false) {
  if(!entries.length)return '';
  return `<div class="classic-grid">${entries.map(entry=>{
    const current=books.find(b=>b.id===entry.bookId);
    const status=current?.analyzed?'继续制作':current?'进入制作':'拍成电影';
    return `<a class="classic-card" data-classic="${entry.id}" href="${classicHref(entry)}"
      ${separateTab?'target="_blank" rel="noopener"':''}>
      ${cover(entry)}
      <span class="classic-info"><strong>${entry.title}</strong>
        <span>${entry.author} · ${entry.genre}</span>
        <span>${classicCount(entry)}</span>
        <b>${status}<svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M3 10H17M11 4L17 10 11 16"/></svg></b>
      </span></a>`;
  }).join('')}</div>`;
}
