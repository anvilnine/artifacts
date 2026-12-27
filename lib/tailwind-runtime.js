// Whether a React page may need Tailwind classes that the build at publish cannot see: then it keeps
// the browser compiler. Runs in the React compiler's child, which already holds Babel.
//
// A miss costs little: the viewer hides an element with an unknown class until the browser compiler
// has styled it. A false alarm costs the whole stylesheet. So this looks only where class names live.
import { types } from '@babel/core';
import { parse } from '@babel/parser';

const KEYS = types.VISITOR_KEYS;
// Attributes whose value is a class list.
const CLASS_ATTRIBUTE = /^class(?:Name)?$|ClassName$/;
// Attributes whose code may run later and add classes: event handlers and refs.
const CODE_ATTRIBUTE = /^on[A-Z]|^ref$/;
// Outside a class attribute, a string counts as a class name being built only when the text glued
// to a value starts like a Tailwind utility that takes one: `bg-`, `hover:text-`, `-mt-`, `w-[`.
const ROOT = 'bg|text|border|ring|outline|decoration|divide|from|via|to|fill|stroke|shadow|accent|caret|placeholder'
  + '|w|h|size|min-w|min-h|max-w|max-h|p[xytrblse]?|m[xytrblse]?|gap|space|inset|top|right|bottom|left|z|order'
  + '|grid|col|row|basis|grow|shrink|flex|rounded|opacity|translate|scale|rotate|skew|leading|tracking|font'
  + '|duration|delay|columns|aspect|blur|brightness|line-clamp|indent';
const UTILITY_PREFIX = new RegExp(`^!?(?:[\\w-]+:)*-?(?:${ROOT})(?:-[a-z\\d./]+)*-$|^!?(?:[\\w-]+:)*-?[a-z][a-z\\d-]*-\\[[^\\]]*$`);
const HOLE = Symbol('value');
const FUNCTION = new Set(['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration', 'ObjectMethod', 'ClassMethod']);

export function needsBrowserTailwind(source) {
  let tree;
  try {
    tree = parse(source, { sourceType: 'module', plugins: ['jsx', 'typescript'] });
  } catch {
    return true;
  }
  // `where` is the kind of place a node sits in: 'class' (a class attribute), 'other' (any other
  // attribute, or text between tags) or 'code'.
  const stack = [[tree.program, null, 'code']];
  while (stack.length) {
    const [node, parent, where] = stack.pop();
    if (namesTailwind(node) || (where !== 'other' && buildsClass(node, parent, where))) return true;
    let inner = where;
    if (node.type === 'JSXAttribute') {
      const name = node.name.type === 'JSXNamespacedName' ? node.name.name.name : node.name.name;
      inner = CLASS_ATTRIBUTE.test(name) ? 'class' : CODE_ATTRIBUTE.test(name) ? 'code' : 'other';
    } else if (node.type === 'JSXExpressionContainer' && parent && parent.type !== 'JSXAttribute') {
      inner = 'other';
    } else if (where === 'other' && FUNCTION.has(node.type)) {
      inner = 'code';
    }
    for (const key of KEYS[node.type] ?? []) {
      for (const child of [node[key]].flat()) {
        if (typeof child?.type === 'string') stack.push([child, node, inner]);
      }
    }
  }
  return false;
}

// A config, `tailwind.colors`, `text/tailwindcss` or a copy of Tailwind. Comments, the page's visible
// text and an import of tailwind-merge do not count.
function namesTailwind(node) {
  const text = node.type === 'StringLiteral' ? node.value
    : node.type === 'Identifier' ? node.name
      : node.type === 'TemplateElement' ? node.value.raw : '';
  // tailwind-merge only drops classes from lists the page spells out.
  return text.includes('tailwind') && text !== 'tailwind-merge';
}

function buildsClass(node, parent, where) {
  const pieces = joined(node, parent, where);
  if (!pieces) return false;
  for (let i = 0; i < pieces.length; i++) {
    if (pieces[i] !== HOLE) continue;
    const before = i > 0 ? pieces[i - 1] : '';
    const after = i < pieces.length - 1 ? pieces[i + 1] : '';
    if (where === 'class') {
      // In a class list, a value glued to any text or to another value makes a new name.
      if (before === HOLE || after === HOLE || glued(before.at(-1)) || glued(after[0])) return true;
    } else if (typeof before === 'string') {
      const prefix = lastWord(before);
      if (prefix && UTILITY_PREFIX.test(prefix)) return true;
    }
  }
  return false;
}

const glued = (char) => char !== undefined && !/\s/.test(char);

// The text after the last space, read from the end: a regex anchored at the end would try every start
// and take quadratic time on long strings such as inline image data. Past the longest class name kept
// (lib/tailwind-css.js), it cannot start one.
function lastWord(text) {
  let start = text.length;
  while (start > 0 && glued(text[start - 1])) {
    if (text.length - --start >= 120) return '';
  }
  return text.slice(start);
}

// The text a node puts together, as strings and HOLEs for the values, with adjacent strings merged.
// Null when the node puts no text together.
function joined(node, parent, where) {
  const pieces = [];
  if (node.type === 'TemplateLiteral') {
    if (!node.expressions.length) return null;
    template(node, pieces);
  } else if (node.type === 'BinaryExpression' && node.operator === '+') {
    // Only the whole chain: `a + b + c` is one string.
    if (parent?.type === 'BinaryExpression' && parent.operator === '+') return null;
    // In source order, without recursion: a chain can have thousands of terms.
    const added = [];
    for (const open = [node]; open.length;) {
      const part = open.pop();
      if (part.type === 'BinaryExpression' && part.operator === '+') open.push(part.right, part.left);
      else added.push(part);
    }
    // Arithmetic, unless a class attribute receives it.
    if (where !== 'class' && !added.some((part) => part.type === 'StringLiteral' || part.type === 'TemplateLiteral')) return null;
    for (const part of added) {
      if (part.type === 'StringLiteral') pieces.push(part.value);
      else if (part.type === 'TemplateLiteral') template(part, pieces);
      else pieces.push(HOLE);
    }
  } else if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed
    && node.callee.property.name === 'join' && node.callee.object.type === 'ArrayExpression') {
    const separator = node.arguments.length === 0 ? ',' : node.arguments[0].type === 'StringLiteral' ? node.arguments[0].value : null;
    if (separator === null) return null;
    node.callee.object.elements.forEach((element, i) => {
      if (i) pieces.push(separator);
      pieces.push(element?.type === 'StringLiteral' ? element.value : HOLE);
    });
  } else {
    return null;
  }
  const merged = [];
  for (const piece of pieces) {
    if (piece !== HOLE && typeof merged.at(-1) === 'string') merged[merged.length - 1] += piece;
    else merged.push(piece);
  }
  return merged;
}

function template(node, pieces) {
  node.quasis.forEach((quasi, i) => {
    pieces.push(quasi.value.cooked ?? quasi.value.raw);
    if (i < node.expressions.length) pieces.push(HOLE);
  });
}
