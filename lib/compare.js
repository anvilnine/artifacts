// What restoring a version would change, as a bounded line comparison for a person to read.
// The shared start and end are skipped as bytes, so an edit deep in a large file is still found.
// Every limit below sets `cut`, and what is shown up to that point is still a real change.

const CONTEXT = 3; // unchanged lines around a change
const REACH = 1_000; // bytes to look for a line break, so one endless line stays small
const MAX_BYTES = 1024 * 1024;
const MAX_LINES = 20_000;
const MAX_EDITS = 1_000;
const MAX_OUTPUT = 400; // lines
const MAX_LINE = 400; // characters
const NL = 10;
const NONE = -1e9;

const midCharacter = (byte) => (byte & 0xc0) === 0x80;

function lineStart(buf, pos, above) {
  const floor = Math.max(0, pos - REACH);
  while (pos > floor && (buf[pos - 1] !== NL || above-- > 0)) pos--;
  while (midCharacter(buf[pos])) pos++;
  return pos;
}

function lineEnd(buf, pos, below) {
  const ceiling = Math.min(buf.length, pos + REACH);
  while (pos < ceiling && (buf[pos] !== NL || below-- > 0)) pos++;
  while (midCharacter(buf[pos])) pos++;
  return pos;
}

function readLines(buf, start, end) {
  const stop = Math.min(end, start + MAX_BYTES);
  const lines = buf.toString('utf8', start, stop).split('\n');
  let cut = stop < end;
  if (cut && lines.length > 1) lines.pop(); // half a line
  if (lines.length > MAX_LINES) {
    lines.length = MAX_LINES;
    cut = true;
  }
  return { lines, cut };
}

// Myers' shortest edit script. Returns the pairs of matching lines, and where the walk stopped:
// both ends, the end of a side that was cut, or the furthest point MAX_EDITS allowed.
function matchLines(a, b) {
  const ids = new Map();
  const [x1, y1] = [a.lines, b.lines].map((lines) => Int32Array.from(lines, (line) => {
    if (!ids.has(line)) ids.set(line, ids.size);
    return ids.get(line);
  }));
  const [n, m] = [x1.length, y1.length];
  const mid = MAX_EDITS + 1;
  const v = new Int32Array(2 * mid + 1).fill(NONE);
  v[mid + 1] = 0;
  const step = (row, k) => {
    const down = row[mid + k + 1] - k <= m ? row[mid + k + 1] : NONE;
    const right = row[mid + k - 1] < n ? row[mid + k - 1] + 1 : NONE;
    return Math.max(down, right);
  };
  const rows = [];
  let end = null;
  for (let d = 0; d <= MAX_EDITS && !end; d++) {
    rows.push(v.slice());
    let best = null;
    for (let k = -d; k <= d && !end; k += 2) {
      let x = step(v, k);
      if (x < 0) { v[mid + k] = NONE; continue; }
      while (x < n && x - k < m && x1[x] === y1[x - k]) x++;
      v[mid + k] = x;
      const y = x - k;
      if (!best || x + y > best.x + best.y) best = { x, y };
      if ((x === n && (y === m || a.cut)) || (y === m && b.cut)) end = { x, y };
    }
    if (d === MAX_EDITS) end ??= best;
  }
  const matches = [];
  let { x, y } = end;
  for (let d = rows.length - 1; d >= 0; d--) {
    const from = step(rows[d], x - y);
    const down = rows[d][mid + x - y + 1] === from;
    while (x > from) matches.push([--x, --y]);
    if (down) y--;
    else x--;
  }
  return { matches: matches.reverse(), end };
}

// Show a long line around the part that differs from the line it replaces.
function clip(text, others) {
  if (text.length <= MAX_LINE) return { text, cut: false };
  let from = 0;
  let to = text.length;
  let shared = 0;
  for (const other of others) {
    const most = Math.min(text.length, other.length);
    let head = 0;
    while (head < most && text[head] === other[head]) head++;
    let tail = 0;
    while (tail < most - head && text[text.length - 1 - tail] === other[other.length - 1 - tail]) tail++;
    if (head + tail <= shared) continue;
    shared = head + tail;
    from = Math.max(0, head - 60);
    to = text.length - Math.max(0, tail - 60);
  }
  const cut = to - from > MAX_LINE;
  const shown = cut ? `${text.slice(from, from + MAX_LINE - 100)} … ${text.slice(to - 100, to)}` : text.slice(from, to);
  return { text: (from ? '…' : '') + shown + (to < text.length ? '…' : ''), cut };
}

// `live` and `restored` are UTF-8 buffers. Each hunk names its first line in the live draft, and
// its lines start with "-" (restoring removes it), "+" (restoring adds it) or a space.
export function compareText(live, restored) {
  const shorter = Math.min(live.length, restored.length);
  let head = 0;
  while (head < shorter && live[head] === restored[head]) head++;
  if (head === live.length && head === restored.length) return { hunks: [], cut: false };
  let tail = 0;
  while (tail < shorter - head && live[live.length - 1 - tail] === restored[restored.length - 1 - tail]) tail++;

  const start = lineStart(live, head, 0);
  const stop = lineEnd(live, live.length - tail, 0);
  const a = readLines(live, start, stop);
  const b = readLines(restored, start, restored.length - (live.length - stop));
  let before = [];
  let after = [];
  if (start > 0) {
    if (live[start - 1] === NL) before = live.toString('utf8', lineStart(live, start, CONTEXT), start - 1).split('\n');
    else for (const { lines } of [a, b]) lines[0] = '…' + lines[0];
  }
  if (stop < live.length) {
    if (live[stop] !== NL) {
      for (const { lines, cut: partial } of [a, b]) if (!partial) lines[lines.length - 1] += '…';
    } else if (stop + 1 < live.length) {
      after = live.toString('utf8', stop + 1, lineEnd(live, stop, CONTEXT)).replace(/\n$/, '').split('\n');
    }
  }

  const { matches, end } = matchLines(a, b);
  const whole = !a.cut && !b.cut && end.x === a.lines.length && end.y === b.lines.length;
  let cut = !whole;
  let line = 1 - before.length;
  for (let i = 0; i < start; i++) if (live[i] === NL) line++;

  const rows = [];
  const keep = (text) => rows.push({ line: line++, op: ' ', text: clip(text, []).text });
  before.forEach(keep);
  let [x, y] = [0, 0];
  for (const [nextX, nextY] of [...matches, [end.x, end.y]]) {
    const gone = a.lines.slice(x, nextX);
    const added = b.lines.slice(y, nextY);
    for (const [op, lines, others] of [['-', gone, added], ['+', added, gone]]) {
      lines.forEach((text, i) => {
        // A long line pairs with the one at its place counted from either end of the change.
        const partners = [others[i], others[others.length - lines.length + i]].filter((t) => t !== undefined);
        const shown = clip(text, partners);
        cut ||= shown.cut;
        // A changed line ending is invisible otherwise.
        rows.push({ line, op, text: shown.text.replaceAll('\r', '␍') });
        if (op === '-') line++;
      });
    }
    if (nextX < end.x) keep(a.lines[nextX]);
    [x, y] = [nextX + 1, nextY + 1];
  }
  if (whole) after.forEach(keep);

  const hunks = [];
  let shown = 0;
  let nearChange = -Infinity;
  const near = rows.map((row, i) => (row.op !== ' ' && (nearChange = i), i - nearChange <= CONTEXT));
  nearChange = Infinity;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].op !== ' ') nearChange = i;
    near[i] ||= nearChange - i <= CONTEXT;
  }
  for (let i = 0; i < rows.length; i++) {
    if (!near[i]) continue;
    if (shown++ === MAX_OUTPUT) { cut = true; break; }
    if (!near[i - 1]) hunks.push({ line: rows[i].line, lines: [] });
    hunks.at(-1).lines.push(rows[i].op + rows[i].text);
  }
  return { hunks, cut };
}
