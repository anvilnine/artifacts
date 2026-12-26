// Tells work that stopped halfway from work that another server is still doing.
//
// Several servers can share one S3 or Postgres store, and a restarted container can overlap the one
// it replaces. A mark in a record says that a rename or a delete began. It does not say whether the
// server that wrote it is still busy. So a server leaves a marked record alone until that record has
// looked the same for longer than any write may take. It measures that with its own clock from the
// moment it first saw the record: no time is stored, so two clocks that differ, or a mark from a
// version that stored none, cannot make it act early.
//
// The other half of the rule is `deadline`: a server that is renaming or deleting stops by itself
// when its time is up, so the two never work on one file together.

import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import { STORAGE_TIMEOUT_MS } from '../storage/index.js';
import { StorageTimeoutError } from './errors.js';
import { WRITE_CEILING_MS } from './write-queue.js';

// The last call may start right before the deadline and take its whole time. The rest is a margin.
export const LEFT_BEHIND_MS = WRITE_CEILING_MS + 2 * STORAGE_TIMEOUT_MS;

// A clock can be set back or forward, and the steady one can stand still while a machine sleeps. The
// one who waits takes the shorter time, the one who works takes the longer.
const clocks = () => [performance.now(), Date.now()];
const passed = (since, now) => since.map((start, i) => now[i] - start);

export function deadline({ now = clocks } = {}) {
  const since = now();
  return () => {
    if (Math.max(...passed(since, now())) > WRITE_CEILING_MS) {
      throw new StorageTimeoutError('the storage backend did not answer in time; retry');
    }
  };
}

// `shared` is false for a store that only one server can use. There the write queue already keeps
// two requests apart, so whatever is found under the lock has stopped. `later` is called when
// something has to wait, so the caller can look again.
export function createLeftBehind({ shared, later = () => {}, now = clocks }) {
  const seen = new Map(); // name -> { print, since, asked }
  const own = new Map(); // print of a record this server marked -> when
  const print = (records) => createHash('sha256').update(JSON.stringify(records)).digest('hex');
  const forget = (map, at, when, ms) => {
    for (const [key, value] of map) if (Math.max(...passed(when(value), at)) > ms) map.delete(key);
  };

  // Under the lock of `name`, where work of this server cannot be running, so its own marks need no wait.
  function stopped(name, ...records) {
    if (!shared) return true;
    const at = now();
    if (records.some((record) => record && own.has(print([record])))) return true;
    const mark = print(records);
    let entry = seen.get(name);
    if (entry?.print !== mark) {
      forget(seen, at, ({ asked }) => asked, 2 * LEFT_BEHIND_MS);
      seen.set(name, entry = { print: mark, since: at });
    }
    entry.asked = at;
    if (Math.min(...passed(entry.since, at)) > LEFT_BEHIND_MS) return true;
    later();
    return false;
  }

  // Call before `record` is stored. It needs an id of its own, or two servers could write the same one.
  function mine(record) {
    const at = now();
    forget(own, at, (since) => since, 24 * 60 * 60 * 1000);
    own.set(print([record]), at);
  }

  return { stopped, mine, notMine: (record) => own.delete(print([record])) };
}
