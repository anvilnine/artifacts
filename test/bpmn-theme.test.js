import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const shell = readFileSync(new URL('../shells/bpmn.html', import.meta.url), 'utf8');
const script = shell.split('<script>').at(-1).split('</script>')[0].replace('{{FILENAME}}', '"map.bpmn"');

test('theme changes reuse a single drawing unless selection or subprocess navigation needs resetting', async () => {
  const events = {};
  const root = new Map();
  const elements = {};
  const document = {
    documentElement: {
      getAttribute: key => root.get(key), setAttribute: (key, value) => root.set(key, value),
      hasAttribute: key => root.has(key), removeAttribute: key => root.delete(key),
    },
    getElementById: id => elements[id] ??= {
      textContent: '"xml"', style: {}, addEventListener() {}, querySelector: () => ({}),
    },
  };
  const box = { x: 10, y: 20, width: 400, height: 300 };
  const views = [];
  let selected = [], roots = [{}];
  const canvas = {
    getRootElements: () => roots,
    zoom: () => views.push('fit'),
    viewbox: value => value ? views.push(value) : box,
  };
  const imports = [];
  class BpmnJS {
    importXML() {
      const pending = Promise.withResolvers();
      imports.push(pending);
      return pending.promise;
    }
    get(name) { return { canvas, selection: { get: () => selected } }[name]; }
    destroy() {}
  }
  const window = { BpmnJS, addEventListener: (type, fn) => { events[type] = fn; } };
  const media = { matches: false, addEventListener() {} };
  const run = new Function('window', 'document', 'BpmnJS', 'matchMedia', 'localStorage', script);
  run(window, document, BpmnJS, () => media, { getItem: () => null });
  const theme = newValue => events.storage({ key: 'artifactTheme', newValue });
  const finish = async () => {
    const pending = imports.at(-1);
    pending.resolve();
    await pending.promise;
  };

  theme('dark');
  assert.equal(imports.length, 1);
  await finish();
  theme('light');
  assert.equal(imports.length, 1);
  assert.deepEqual(views, ['fit', box]);

  selected = [{}];
  theme('dark');
  assert.equal(imports.length, 2);
  await finish();
  selected = [];
  roots = [{}, {}];
  theme('light');
  assert.equal(imports.length, 3);

  // A failed replacement must not be reused, even when it has already created a root.
  imports.at(-1).reject(new Error('import failed'));
  await assert.rejects(imports.at(-1).promise);
  assert.ok(root.has('data-render-failed'));
  roots = [{}];
  theme('dark');
  assert.equal(imports.length, 4);
  await finish();
  assert.ok(!root.has('data-render-failed'));
  assert.deepEqual(views, ['fit', box, box, 'fit']);
});
