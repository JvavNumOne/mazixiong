import { icon } from './icons.js';

function element(tag, cls, ...children) {
  const item = document.createElement(tag);
  item.className = cls;
  item.append(...children);
  return item;
}

// Only the explicit action button accepts. Escape, dismissing the backdrop
// and closing a parent workflow must never start a generation.
export function askAction({
  title, subject, symbol = 'refresh-cw', description, facts = [], controls, change, keep, fee,
  accept, cancel = '取消', destructive = false,
}) {
  const root = document.getElementById('inkbear');
  if (!root || root.querySelector('dialog.actionDialog')) return Promise.resolve(false);
  const close = element('button', 'sq', icon('x'));
  close.setAttribute('aria-label', '关闭');
  const heading = element('h2', '', title);
  heading.id = 'actionTitle';
  const head = element('div', 'actionHead',
    element('span', 'actionMark', icon(symbol)),
    element('div', '', heading, element('p', '', subject)),
    close,
  );
  const body = element('div', 'actionBody');
  body.id = 'actionDetails';
  if (description) body.append(element('p', 'actionLead', description));
  if (facts.length) {
    const list = element('dl', 'actionFacts');
    for (const [label, value] of facts)
      list.append(element('div', '', element('dt', '', label), element('dd', '', String(value))));
    body.append(list);
  }
  if (controls) body.append(controls);
  if (change) body.append(element('p', 'actionImpact', icon('circle-alert'), element('span', '', change)));
  if (keep) body.append(element('p', 'actionKeep', icon('shield-check'), element('span', '', keep)));
  if (fee) {
    const [amount, ...detail] = fee.split(' · ');
    body.append(element('div', 'actionFee', element('strong', '', amount),
      element('small', '', [...detail, '实际费用以服务商账单为准'].join(' · '))));
  }

  const back = element('button', 'secondary', cancel);
  back.autofocus = true;
  const submit = element('button', 'primary', accept);
  for (const button of [back, close, submit]) button.type = 'button';
  const dialog = element('dialog', 'actionDialog', head, body, element('div', 'actionFoot', back, submit));
  if (destructive) dialog.classList.add('actionDanger');
  dialog.setAttribute('aria-labelledby', heading.id);
  dialog.setAttribute('aria-describedby', body.id);
  return new Promise((resolve) => {
    close.onclick = back.onclick = () => dialog.close();
    submit.onclick = () => dialog.close('accept');
    // A drag that starts inside the sheet is never a backdrop click.
    let outside = false;
    dialog.onpointerdown = (event) => { outside = event.target === dialog; };
    dialog.onclick = (event) => {
      if (outside && event.target === dialog) dialog.close();
    };
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue === 'accept');
    };
    root.append(dialog);
    dialog.showModal();
  });
}
