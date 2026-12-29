// What the command palette understands from typed or pasted text. The dashboard runs this file
// too, so it uses nothing but lib/search.js and the arguments it is given.
import { foldText, searchArtifacts } from './search.js';

const DAY = 864e5;
const APPS = ['apk', 'aab', 'ipa', 'dmg', 'pkg', 'msix', 'deb'];
// Word -> the stored types it stands for. The label is what the palette shows back.
const TYPE_WORDS = new Map([
  ['PDF', ['pdf'], 'pdf pdfs'],
  ['HTML', ['html'], 'html page pages'],
  ['Markdown', ['md'], 'md markdown'],
  ['React', ['jsx', 'tsx'], 'react component components'],
  ['React (JSX)', ['jsx'], 'jsx'],
  ['React (TSX)', ['tsx'], 'tsx'],
  ['BPMN', ['bpmn'], 'bpmn diagram diagrams'],
  ['Picture', ['image'], 'picture pictures image images photo photos'],
  ['Zipped site', ['zip'], 'zip zips site sites'],
  ['Short link', ['redirect'], 'shortlink shortlinks redirect redirects'],
  ['App', APPS, 'app apps build builds'],
  ['Android build', ['apk', 'aab'], 'android'],
  ['iPhone build', ['ipa'], 'ios iphone'],
  ['macOS build', ['dmg', 'pkg'], 'mac macos'],
  ...APPS.map((t) => [t.toUpperCase(), [t], t]),
  ['Windows build', ['msix'], 'windows'],
  ['Linux build', ['deb'], 'linux'],
].flatMap(([label, types, words]) => words.split(' ').map((w) => [w, { label, types }])));

const isExpired = (a, now) => a.expiresAt != null && a.expiresAt !== '' && !(Date.parse(a.expiresAt) > now);
const STATES = {
  public: ['Public', (a) => (a.visibility || 'public') === 'public'],
  private: ['Private', (a) => a.visibility === 'private'],
  password: ['Password', (a) => a.visibility === 'password'],
  off: ['Turned off', (a) => !!a.disabled],
  ended: ['Ended', isExpired],
  starred: ['Starred', (a, now, o) => !!o.starred?.(a)],
  'no-project': ['No project', (a) => !a.project],
};
// Other words for the same states and filters, from older habits and links.
const SAME = { disabled: 'off', expired: 'ended', unfiled: 'no-project', expires: 'ends' };
const same = (w) => (Object.hasOwn(SAME, w) ? SAME[w] : w);

export const FILTER_KEYS = ['type', 'project', 'is', 'ends', 'expires', 'tag', 'created', 'updated'];
// Offered while a filter is being typed.
export const FILTER_VALUES = {
  type: ['pdf', 'html', 'md', 'react', 'site', 'app', 'android', 'ios', 'shortlink', 'bpmn', 'picture'],
  is: Object.keys(STATES),
  ends: ['today', 'tomorrow', '7d', '30d', 'never'],
  created: ['today', 'yesterday', '7d', '30d'],
  updated: ['today', 'yesterday', '7d', '30d'],
};

function startOfDay(ms, offset = 0) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime();
}
const dayText = (ms) => new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(ms);
// `to` is the first moment after the range.
function rangeText({ from, to }) {
  const last = to - 1;
  return startOfDay(from) === startOfDay(last) ? 'on ' + dayText(from) : dayText(from) + ' to ' + dayText(last);
}
const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const toNumber = (w) => /^\d{1,3}$/.test(w || '') ? Number(w) : w === 'a' || w === 'an' ? 1 : NUMBERS.indexOf(w || '');
const UNIT = { day: 1, days: 1, week: 7, weeks: 7, month: 30, months: 30 };

// Reads a time at words[i]. Answers how many words it took and the range, or null. Weeks start on
// Monday. `ahead` is for an expiry, where a bare number or weekday means the future.
function readWhen(words, i, now, ahead) {
  let n = 0;
  while (['on', 'in', 'within', 'during', 'the', 'over'].includes(words[i + n])) n++;
  const w = words[i + n], next = words[i + n + 1];
  const day = (offset, used = 1) => ({ used: n + used, from: startOfDay(now, offset), to: startOfDay(now, offset + 1) });
  const span = (days, future, used) => future
    ? { used: n + used, from: now, to: startOfDay(now, days + 1) }
    : { used: n + used, from: startOfDay(now, -days), to: startOfDay(now, 1) };
  if (w === 'today') return day(0);
  if (w === 'yesterday') return day(-1);
  if (w === 'tomorrow') return day(1);
  if (['this', 'last', 'next'].includes(w) && (next === 'week' || next === 'month')) {
    const step = { this: 0, last: -1, next: 1 }[w];
    const d = new Date(now);
    if (next === 'week') {
      const monday = -((d.getDay() + 6) % 7) + 7 * step;
      return { used: n + 2, from: startOfDay(now, monday), to: startOfDay(now, monday + 7) };
    }
    return { used: n + 2, from: new Date(d.getFullYear(), d.getMonth() + step, 1).getTime(), to: new Date(d.getFullYear(), d.getMonth() + step + 1, 1).getTime() };
  }
  if (w === 'past' && UNIT[next]) return span(UNIT[next], false, 2);
  if (['last', 'past', 'next'].includes(w) && toNumber(next) > 0 && UNIT[words[i + n + 2]]) {
    return span(toNumber(next) * UNIT[words[i + n + 2]], w === 'next', 3);
  }
  if (toNumber(w) > 0 && UNIT[next]) {
    const days = toNumber(w) * UNIT[next];
    if (words[i + n + 2] === 'ago') return day(-days, 3);
    if (n || ahead) return span(days, ahead, 2);
  }
  const weekday = WEEKDAYS.indexOf(w);
  if (weekday >= 0) {
    const gap = (weekday - new Date(now).getDay() + 7) % 7;
    return day(ahead ? gap : gap ? gap - 7 : 0);
  }
  return readDate(w, n + 1);
}
function readDate(text, used) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(text || '');
  if (!m) return null;
  const from = new Date(+m[1], +m[2] - 1, +m[3]);
  if (from.getMonth() !== +m[2] - 1 || from.getDate() !== +m[3]) return null;
  return { used, from: from.getTime(), to: new Date(+m[1], +m[2] - 1, +m[3] + 1).getTime() };
}
const DATE_FIELDS = { created: ['createdAt', 'Published'], updated: ['updatedAt', 'Changed'], ends: ['expiresAt', 'Ends'] };
function dateFilter(key, range, lapsed) {
  const [field, label] = DATE_FIELDS[key];
  const past = key === 'ends' && (lapsed || range.to <= range.now);
  // "Ending today" leaves out what ended this morning, and "ended today" what has not yet.
  if (key === 'ends') range = past ? { ...range, to: Math.min(range.to, range.now) } : { ...range, from: Math.max(range.from, range.now) };
  return { key, label: (past ? 'Ended ' : label + ' ') + rangeText(range), test: (a) => { const t = Date.parse(a[field]); return t >= range.from && t < range.to; } };
}

function projectTest(roots) {
  if (roots.length === 1) {
    const root = roots[0], prefix = root + '/';
    return (a) => !!a.project && (a.project === root || a.project.startsWith(prefix));
  }
  // A short query can match thousands of projects. Check only the file's path and its parents.
  const matches = new Set(roots);
  return (a) => {
    let path = a.project;
    while (path) {
      if (matches.has(path)) return true;
      const slash = path.lastIndexOf('/');
      if (slash < 0) break;
      path = path.slice(0, slash);
    }
    return false;
  };
}

function projectFilter(value, projects) {
  const want = foldText(value).replace(/ ?\/ ?/g, '/').replace(/^\/|\/$/g, '');
  const all = projects.map((path) => [path, foldText(path)]);
  const exact = all.filter(([, p]) => p === want || p.endsWith('/' + want));
  const roots = (exact.length ? exact : all.filter(([, p]) => p.includes(want))).map(([path]) => path);
  if (!want || !roots.length) return null;
  return {
    key: 'project',
    label: 'In ' + (exact.length === 1 ? roots[0] : value).split('/').join(' / '),
    test: projectTest(roots),
  };
}

function explicitFilter(key, value, o) {
  const v = foldText(value);
  if (key === 'type') {
    const t = TYPE_WORDS.get(v);
    return t ? { key, label: t.label, test: (a) => t.types.includes(a.type) } : { problem: '“' + value + '” is not a file type. Try pdf, html, md, react, site, app or shortlink.' };
  }
  if (key === 'is') {
    if (!Object.hasOwn(STATES, same(v))) return { problem: 'Use is: with ' + Object.keys(STATES).join(', ') + '.' };
    const [label, test] = STATES[same(v)];
    return { key, label, test: (a) => test(a, o.now, o) };
  }
  if (key === 'tag') return { key, label: 'Tagged ' + v, test: (a) => (a.tags || []).some((t) => foldText(t) === v) };
  if (key === 'project') {
    return projectFilter(value, o.projects) || (v === 'none' ? { key, label: 'No project', test: (a) => !a.project } : { problem: 'No project matches “' + value + '”.' });
  }
  if (key === 'ends' && v === 'never') return { key, label: 'No end date', test: (a) => !a.expiresAt };
  const short = /^(\d{1,3})(d|w|m)$/.exec(v);
  const words = short ? [short[1], { d: 'days', w: 'weeks', m: 'months' }[short[2]]] : v.split(/[ -](?!\d)/);
  const ahead = key === 'ends';
  // The leading "in" lets a bare 7d mean the last seven days as well as the next seven.
  const when = readDate(v, 1) || readWhen(['in', ...words], 0, o.now, ahead);
  return when ? dateFilter(key, { ...when, now: o.now }) : { problem: 'Use ' + key + ': with a time such as 7d, today or 2026-12-31.' };
}

const VERBS = {
  shared: 'created', published: 'created', created: 'created', uploaded: 'created', made: 'created', added: 'created',
  updated: 'updated', changed: 'updated', edited: 'updated', modified: 'updated',
  ending: 'ends', ends: 'ends', end: 'ends', ended: 'ends', expiring: 'ends', expires: 'ends', expire: 'ends', expired: 'ends',
};
// Words that only join the others. They go once something else in the sentence was understood.
const JOINING = new Set('a all an and any are artifact artifacts file files find for from i in list me my of on show that the to was were which with'.split(' '));

function readSentence(words, o) {
  const filters = [], rest = [];
  let timed = false;
  // A "not" would turn the meaning around. Search for the words instead of guessing.
  if (words.some((w) => ['not', 'no', 'without', 'except'].includes(w))) return { filters, timed, rest: words };
  for (let i = 0; i < words.length;) {
    const w = words[i], verb = Object.hasOwn(VERBS, w) ? VERBS[w] : '';
    if (verb) {
      const gone = w === 'expired' || w === 'ended';
      const when = readWhen(words, i + 1, o.now, verb === 'ends' && !gone);
      if (when) { filters.push(dateFilter(verb, { ...when, now: o.now }, gone)); timed = true; i += 1 + when.used; continue; }
      if (w === 'ending' || w === 'expiring') { filters.push(explicitFilter('ends', '30d', o)); timed = true; i += words[i + 1] === 'soon' ? 2 : 1; continue; }
    }
    const when = readWhen(words, i, o.now, false);
    if (when) {
      filters.push(dateFilter(when.from >= startOfDay(o.now, 1) ? 'ends' : 'updated', { ...when, now: o.now }));
      timed = true; i += when.used; continue;
    }
    if (['in', 'from', 'under'].includes(w)) {
      let found = null, used = 0;
      for (let n = Math.min(6, words.length - i - 1); n && !found; n--) {
        const name = words.slice(i + 1, i + 1 + n).join(' ');
        const p = o.projects.some((path) => { const f = foldText(path); return f === name || f.endsWith('/' + name); }) && projectFilter(name, o.projects);
        if (p) { found = p; used = n; }
      }
      if (found) { filters.push(found); i += 1 + used + (words[i + 1 + used] === 'project' ? 1 : 0); continue; }
    }
    if (w === 'tagged' && words[i + 1]) { filters.push(explicitFilter('tag', words[i + 1], o)); i += 2; continue; }
    if (w === 'turned' && words[i + 1] === 'off') { filters.push(explicitFilter('is', 'off', o)); i += 2; continue; }
    const state = w === 'password-protected' ? 'password' : same(w);
    // "off" alone is too common a word to read as a state.
    if (state !== 'off' && state !== 'ends' && Object.hasOwn(STATES, state)) {
      filters.push(explicitFilter('is', state, o));
      i += w === 'password' && words[i + 1] === 'protected' ? 2 : 1; continue;
    }
    if (TYPE_WORDS.has(w)) {
      // "Android builds" is one kind of file, not two.
      const pair = words[i + 1];
      filters.push(explicitFilter('type', w, o));
      i += !['build', 'builds', 'app', 'apps'].includes(w) && ['build', 'builds', 'app', 'apps', 'file', 'files'].includes(pair) ? 2 : 1; continue;
    }
    rest.push(w); i++;
  }
  return { filters, timed, rest: filters.length ? rest.filter((w) => !JOINING.has(w)) : rest };
}

// Splits typed text into filters written as key:value, filters read from plain words, and the
// words that are left. `o` is { now, projects: [path], starred(a) }.
export function parseQuery(text, o) {
  const explicit = [], problems = [], words = [];
  let completing = null;
  const re = /([a-z]+):("[^"]*"?|\S*)|\S+/gi;
  const source = String(text || '');
  for (const m of source.matchAll(re)) {
    const written = (m[1] || '').toLowerCase();
    if (!FILTER_KEYS.includes(written)) { words.push(m[0]); continue; }
    const key = same(written);
    const value = m[2].replace(/^"|"$/g, '').trim();
    const last = m.index + m[0].length === source.length;
    if (last) completing = { key, value, at: m.index };
    if (!value) continue;
    const f = explicitFilter(key, value, o);
    if (f.problem) problems.push(f.problem);
    else explicit.push(f);
  }
  const plain = words.join(' ');
  const sentence = readSentence(foldText(plain).split(' ').filter(Boolean), o);
  return { text: plain, explicit, natural: sentence.filters, timed: sentence.timed, rest: sentence.rest.join(' '), problems, completing };
}

// Several values of one key widen the search, different keys narrow it.
function passes(filters) {
  const byKey = new Map();
  for (const f of filters) byKey.set(f.key, [...(byKey.get(f.key) || []), f]);
  const groups = [...byKey.values()];
  return (a) => groups.every((g) => g.some((f) => f.test(a)));
}

// `named` holds files whose title, slug, project or tags have the words as typed. `understood`
// holds files that fit the sentence. One adjective in a name that exists stays a name.
export function findFiles(items, q) {
  if (q.problems.length) return { named: [], understood: [], filters: q.explicit };
  const base = q.explicit.length ? items.filter(passes(q.explicit)) : items;
  const named = q.text ? searchArtifacts(base, q.text) : base;
  const reads = q.natural.length && (q.timed || q.natural.length > 1 || !q.rest || !named.length);
  if (!reads) return { named, understood: [], filters: q.explicit };
  const fits = base.filter(passes(q.natural));
  const shown = new Set(named);
  const understood = (q.rest ? searchArtifacts(fits, q.rest) : searchArtifacts(fits, '')).filter((a) => !shown.has(a));
  return { named, understood, filters: [...q.explicit, ...q.natural] };
}

// One whole address and nothing else. `homes` are the addresses this server answers on.
export function readAddress(text, homes) {
  const s = String(text || '').trim();
  let u;
  try { if (!/^https?:\/\/\S+$/i.test(s)) return null; u = new URL(s); } catch { return null; }
  for (const home of homes) {
    let h;
    try { h = new URL(home); } catch { continue; }
    const root = h.pathname.replace(/\/+$/, '');
    if (u.host !== h.host || !(u.pathname + '/').startsWith(root + '/')) continue;
    const decode = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
    const m = /^\/a\/(?:_pins\/)?([a-z0-9][a-z0-9-]{2,63})(?:\/|$)/.exec(u.pathname.slice(root.length));
    if (m) return { kind: 'file', slug: m[1] };
    if (u.hash.startsWith('#a/')) return { kind: 'file', slug: decode(u.hash.slice(3)) };
    if (u.hash.startsWith('#project/')) return { kind: 'project', path: u.hash.slice(9).split('/').map(decode).join('/') };
    return { kind: 'home' };
  }
  return { kind: 'web', url: s };
}

// A link ready to paste somewhere else. Titles are typed by people, so each format escapes them.
export function copyAs(format, { title, url, embed }) {
  const flat = String(title).replace(/\s+/g, ' ').trim();
  const html = (s) => s.replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  if (format === 'markdown') return '[' + flat.replace(/[\\[\]`*_<>]/g, '\\$&') + '](' + url.replace(/[()\\]/g, (c) => '%' + c.charCodeAt(0).toString(16)) + ')';
  if (format === 'html') return '<a href="' + html(url) + '">' + html(flat) + '</a>';
  if (format === 'iframe') return '<iframe src="' + html(embed) + '" title="' + html(flat) + '" width="100%" height="600" style="border:0" loading="lazy"></iframe>';
  return url;
}
