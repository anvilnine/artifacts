// The dashboard draws published pages: the frame that does it must stay locked, whatever the file says.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../public/dashboard/file.js', import.meta.url), 'utf8');
const rules = source.match(/^const FRAME_RULES = .*$/m)[0];
const code = source.slice(source.indexOf('function safeFrame('), source.indexOf('// The text of an answer'));
const document = { createElement: () => ({ attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } }) };
const safeFrame = new Function('document', `${rules}; ${code}; return safeFrame;`)(document);

test('a drawn page runs in an empty sandbox, under rules the file cannot comment out or precede', () => {
  for (const [html, doctype] of [['<!DOCTYPE html><h1>x</h1>', '<!DOCTYPE html>'], ['<!-- <head> --><script>x()</script>', '']]) {
    const frame = safeFrame(html);
    assert.equal(frame.attributes.sandbox, '');
    assert.ok(frame.srcdoc.startsWith(doctype + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\';'), frame.srcdoc);
  }
});
