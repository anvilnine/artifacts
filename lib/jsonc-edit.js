// Adds or removes one entry in a JSON file that people also edit by hand, and changes nothing else:
// comments, order, spacing and trailing commas stay. JSON.parse and JSON.stringify would lose them.

import { isDeepStrictEqual } from 'node:util';

const SPACE = /[ \t\r\n\ufeff]/;

// Values keep the place they were read from. Throws on anything that is not JSON with comments.
export function parseJsonc(text) {
  let at = 0;
  const bad = () => { throw new SyntaxError(`not valid JSON at character ${at}`); };
  const skip = () => {
    for (;;) {
      if (SPACE.test(text[at] ?? '')) at++;
      else if (text.startsWith('//', at)) { while (at < text.length && text[at] !== '\n') at++; }
      else if (text.startsWith('/*', at)) { at = text.indexOf('*/', at) + 2; if (at < 2) bad(); }
      else return;
    }
  };
  const literal = () => {
    const match = /^(?:"(?:[^"\\\x00-\x1f]|\\.)*"|-?\d[\d.eE+-]*|true|false|null)/.exec(text.slice(at));
    if (!match) bad();
    at += match[0].length;
    return JSON.parse(match[0]);
  };
  const list = (close, item) => {
    at++;
    for (;;) {
      skip();
      if (text[at] === close) { at++; return; }
      item();
      skip();
      if (text[at] === ',') at++;
      else if (text[at] !== close) bad();
    }
  };
  const value = (depth) => {
    if (depth > 100) bad();
    skip();
    const node = { start: at };
    if (text[at] === '{') {
      node.members = [];
      node.value = {};
      list('}', () => {
        const start = at;
        if (text[at] !== '"') bad();
        const key = literal();
        skip();
        if (text[at++] !== ':') bad();
        // Two entries under one name: no telling which one the program reads.
        if (Object.hasOwn(node.value, key)) bad();
        const child = value(depth + 1);
        node.members.push({ key, start, node: child });
        Object.defineProperty(node.value, key, { value: child.value, enumerable: true });
      });
    } else if (text[at] === '[') {
      node.value = [];
      list(']', () => node.value.push(value(depth + 1).value));
    } else {
      node.value = literal();
    }
    node.end = at;
    return node;
  };
  const root = value(0);
  skip();
  if (at !== text.length) bad();
  return root;
}

const memberOf = (node, key) => node.members?.find((m) => m.key === key);

function indentOf(text, node, fallback) {
  const first = node.members[0];
  const before = first && /(?:^|\n)([ \t]*)$/.exec(text.slice(0, first.start));
  return before ? before[1] : fallback;
}

function insert(text, node, key, value, indent) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const outer = /(?:^|\n)([ \t]*)[^\n]*$/.exec(text.slice(0, node.start + 1))[1];
  const inner = indentOf(text, node, outer + indent);
  const body = `${JSON.stringify(key)}: ${JSON.stringify(value, null, indent).replaceAll('\n', eol + inner)}`;
  let at = node.start + 1;
  if (!node.members.length) {
    const rest = text.slice(at, node.end - 1);
    return `${text.slice(0, at)}${eol}${inner}${body}${rest.trim() ? rest : `${eol}${outer}`}${text.slice(node.end - 1)}`;
  }
  // First in the object, after a comment on the line of the brace, so every comment stays beside
  // what it talks about.
  const line = /^[ \t]*(?:\/\/[^\n]*?|\/\*(?:(?!\*\/)[^\n])*\*\/[ \t]*)?(?=\r?\n)/.exec(text.slice(at));
  if (line) at += line[0].length;
  return line
    ? `${text.slice(0, at)}${eol}${inner}${body},${text.slice(at)}`
    : `${text.slice(0, at)} ${body},${text.slice(at)}`;
}

function drop(text, node, key) {
  const member = memberOf(node, key);
  let from = member.start;
  let to = member.node.end;
  const comma = /^(?:[ \t\r\n]|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*?,/.exec(text.slice(to));
  const last = node.members.at(-1) === member;
  if (comma) to += comma[0].length;
  else if (last && node.members.length > 1) {
    // The comma before it has to go too. It is the first one after the previous value that is not
    // inside a comment.
    const previous = node.members.at(-2).node.end;
    const before = /^(?:[ \t\r\n]|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*?,/.exec(text.slice(previous));
    const cut = previous + before[0].length;
    text = `${text.slice(0, cut - 1)} ${text.slice(cut)}`;
  }
  // The line break before it goes too, unless what follows would land in a comment above.
  const ownLine = /^[ \t]*(?:\r?\n|\/\/)/.test(text.slice(to));
  from -= (ownLine ? /(?:\r?\n)?[ \t]*$/ : /[ \t]*$/).exec(text.slice(0, from))[0].length;
  return text.slice(0, from) + text.slice(to);
}

// The last check before anyone writes the result: it must read as the old settings plus or minus
// the one entry.
function same(result, expected) {
  if (!isDeepStrictEqual(parseJsonc(result).value, expected)) throw new SyntaxError('could not edit this file safely');
  return result;
}

// Returns the new text. `parent` is a key at the top level, made when it is missing.
export function addEntry(text, parent, key, value) {
  const root = parseJsonc(text);
  if (!root.members) throw new SyntaxError('not a JSON object');
  const indent = indentOf(text, root, '  ') || '  ';
  const holder = memberOf(root, parent);
  if (holder && (!holder.node.members || memberOf(holder.node, key))) throw new SyntaxError(`cannot add to ${parent}`);
  const expected = { ...root.value, [parent]: { ...holder?.node.value, [key]: value } };
  return same(holder
    ? insert(text, holder.node, key, value, indent)
    : insert(text, root, parent, { [key]: value }, indent), expected);
}

// `dropParent` also removes the parent when nothing else is left in it.
export function removeEntry(text, parent, key, { dropParent = false } = {}) {
  const root = parseJsonc(text);
  const holder = memberOf(root, parent)?.node;
  if (!holder || !memberOf(holder, key)) return text;
  const { [key]: _, ...others } = holder.value;
  const expected = { ...root.value, [parent]: others };
  let result = drop(text, holder, key);
  if (holder.members.length === 1) {
    const tail = text.slice(holder.end - 1);
    const left = result.slice(holder.start + 1, result.length - tail.length);
    if (!left.trim() && dropParent) {
      delete expected[parent];
      result = drop(text, root, parent);
    } else if (!left.trim()) {
      result = `${text.slice(0, holder.start)}{${tail}`;
    }
  }
  return same(result, expected);
}

// Changes one value inside an entry and nothing else in it. The field has to be there already.
export function setField(text, parent, key, field, value) {
  const root = parseJsonc(text);
  const entry = memberOf(memberOf(root, parent)?.node ?? {}, key)?.node;
  const old = entry && memberOf(entry, field)?.node;
  if (!old) throw new SyntaxError(`${key} has no ${field}`);
  const expected = structuredClone(root.value);
  expected[parent][key][field] = value;
  return same(text.slice(0, old.start) + JSON.stringify(value) + text.slice(old.end), expected);
}
