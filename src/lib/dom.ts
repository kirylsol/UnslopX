/** Tiny element builder: h('button', { onclick }, 'Save') */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Omit<HTMLElementTagNameMap[K], 'style'>> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
}

export const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

/** A switch with a label. */
export function toggle(label: string, checked: boolean, onChange: (on: boolean) => void): HTMLLabelElement {
  const input = h('input', { type: 'checkbox', checked, className: 'switch' });
  input.setAttribute('role', 'switch');
  input.onchange = () => onChange(input.checked);
  return h('label', { className: 'row' }, h('span', {}, label), input);
}
