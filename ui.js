import { icon } from './icons.js';

export function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

export function iconNode(name, className = '') {
  const element = node('span', className);
  element.dataset.icon = name;
  element.innerHTML = icon(name);
  return element;
}

export function button(label, className) {
  const element = node('button', className, label);
  element.type = 'button';
  return element;
}
