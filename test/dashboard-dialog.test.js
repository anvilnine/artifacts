import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const script = await readFile(new URL('../public/dashboard/base.js', import.meta.url), 'utf8');
const helpers = /function toastHost\([^]*?function placeToasts\([^\n]+/.exec(script)[0];
const open = /const opener = [^]*?function openDlg\([^]*?\n\}\n/.exec(script)[0];

test('New positions empty notifications before layout and keeps actions available if opening fails', () => {
  const body = { appendChild(el) { el.parentElement = this; } };
  const toasts = { parentElement: body };
  let visible = false, fail = false;
  const hosts = [];
  const dNew = {
    appendChild: body.appendChild,
    showModal() {
      hosts.push(toasts.parentElement);
      if (fail) throw new Error('detached');
      this.open = true;
    },
  };
  const noop = () => {};
  const openDlg = new Function('document', '$', 'qs', 'qsa', 'closeMenu', 'hideToast', 'holdBack',
    `${helpers}\n${open}\nreturn openDlg;`)({ body, activeElement: body }, id => ({ dNew, toasts })[id],
    () => visible, () => dNew.open ? [dNew] : [], noop, noop, noop);

  fail = true;
  assert.throws(() => openDlg(dNew), /detached/);
  assert.equal(hosts.pop(), dNew);
  assert.equal(toasts.parentElement, body);

  fail = false;
  visible = true;
  openDlg(dNew);
  assert.equal(hosts.pop(), body);
  assert.equal(toasts.parentElement, dNew);
});
