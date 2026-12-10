import { WidgetType } from '@codemirror/view';

/**
 * Someone else's cursor in the text, with their name on a small flag: a
 * collaborator (`pyx-rcaret`) or the AI (`pyx-aicaret`). `at` = when they last
 * moved: a move rebuilds the widget, which replays the flag's fade (shown
 * while they type, then gone). The label is text, never HTML: names come from
 * other people.
 */
export class NameCaret extends WidgetType {
  constructor(cls, label, color, at) { super(); this.cls = cls; this.label = label; this.color = color; this.at = at; }
  eq(o) { return o.cls === this.cls && o.label === this.label && o.color === this.color && o.at === this.at; }
  toDOM() {
    const el = document.createElement('span');
    el.className = this.cls;
    el.style.setProperty('--c', this.color);
    const flag = document.createElement('span');
    flag.className = `${this.cls}-flag`;
    flag.textContent = this.label;
    el.appendChild(flag);
    return el;
  }
  ignoreEvent() { return true; }
}
