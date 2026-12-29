import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const shell = readFileSync(new URL('../shells/image.html', import.meta.url), 'utf8');
const run = new Function('document', 'window', 'ResizeObserver', shell.match(/<script>([^]*?)<\/script>/)[1]);

function viewer() {
  const picture = Object.assign(new EventTarget(), { naturalWidth: 0, naturalHeight: 0 });
  const stage = { clientWidth: 400, clientHeight: 800 };
  const attrs = new Map();
  const zoom = Object.assign(new EventTarget(), {
    setAttribute: (key, value) => attrs.set(key, value),
    removeAttribute: key => attrs.delete(key),
  });
  const elements = { picture, stage, zoom, failed: { hidden: true }, loading: { hidden: false } };
  const classes = new Set();
  const classList = {
    contains: name => classes.has(name),
    toggle: (name, on) => on ? classes.add(name) : classes.delete(name),
  };
  let resize;
  class ResizeObserver {
    constructor(callback) { this.callback = callback; }
    observe(target) { if (target === picture) resize = this.callback; }
    disconnect() { resize = null; }
  }
  const window = Object.assign(new EventTarget(), { ResizeObserver });
  run({ documentElement: { classList }, getElementById: id => elements[id] }, window, ResizeObserver);
  function tap() {
    Object.assign(picture, {
      naturalWidth: 1200, naturalHeight: 900, offsetWidth: 1200, offsetHeight: 900,
      getBoundingClientRect: () => ({ left: 0, top: 250, width: 400, height: 300 }),
    });
    resize?.();
    zoom.dispatchEvent(Object.assign(new Event('click'), { clientX: 250, clientY: 400 }));
  }
  return { ...elements, attrs, classes, tap, resize: () => resize?.(), observing: () => !!resize };
}

test('a tap while the picture loads stays zoomed when the rest arrives', () => {
  const v = viewer();
  v.resize();
  assert.equal(v.attrs.has('role'), false);
  v.tap();
  assert.equal(v.attrs.get('role'), 'button');
  assert.equal(v.observing(), false);
  assert.ok(v.classes.has('full'));
  assert.deepEqual([v.stage.scrollLeft, v.stage.scrollTop], [550, 50]);
  assert.equal(v.loading.hidden, false);
  v.picture.dispatchEvent(new Event('load'));
  assert.equal(v.loading.hidden, true);
  assert.equal(v.attrs.get('aria-pressed'), 'true');
});

test('an image error clears early zoom and leaves the failure message in view', () => {
  const v = viewer();
  v.tap();
  assert.ok(v.classes.has('full'));
  v.picture.naturalWidth = v.picture.naturalHeight = 0;
  v.picture.dispatchEvent(new Event('error'));
  assert.equal(v.failed.hidden, false);
  assert.equal(v.classes.has('full'), false);
  assert.equal(v.attrs.has('role'), false);
  assert.deepEqual([v.stage.scrollLeft, v.stage.scrollTop], [0, 0]);
});
