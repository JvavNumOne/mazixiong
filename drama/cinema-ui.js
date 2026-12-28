export const esc = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
export const icon = name => `<i data-icon="${name}"></i>`;
export const fmt = n => n.toLocaleString('zh-CN');
const pad = n => String(n).padStart(2,'0');
export const clock = n => (n>=3600?pad(Math.floor(n/3600))+':':'')+pad(Math.floor(n/60)%60)+':'+pad(n%60);
export const btn = (cmd,label,cls='',attrs='') => `<button type="button" data-cmd="${esc(cmd)}" class="${cls}" ${attrs}>${label}</button>`;
