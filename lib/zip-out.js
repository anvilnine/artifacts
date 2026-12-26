// Writes a zip one file at a time, without compressing. The files of a zip site can be 100 MB together,
// and packing them in memory would stall every other request while it ran. A plain zip stops at 65,535
// files and 4 GB; past either, the list at the end is written as ZIP64.

import zlib from 'node:zlib';

import { crc32 as slowCrc32 } from './qr.js';

// Newer than Node 22.0, and much faster than ours.
const crc32 = zlib.crc32 ?? slowCrc32;

const UTF8_NAMES = 0x0800;
const MAX_16 = 0xffff;
const MAX_32 = 0xffffffff;

function dosTime(date) {
  const d = new Date(Math.max(date, Date.UTC(1980, 0, 1)));
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    day: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

function record(size, signature) {
  const buf = Buffer.alloc(size);
  buf.write(signature, 'latin1');
  return buf;
}

// The bytes that close an archive: how many files it lists, how long the list is and where it starts.
export function zipEnd(count, size, start) {
  const out = [];
  if (count >= MAX_16 || size >= MAX_32 || start >= MAX_32) {
    const end64 = record(56, 'PK\x06\x06');
    end64.writeBigUInt64LE(44n, 4); // length of what follows
    end64.writeUInt16LE(45, 12);
    end64.writeUInt16LE(45, 14);
    end64.writeBigUInt64LE(BigInt(count), 24);
    end64.writeBigUInt64LE(BigInt(count), 32);
    end64.writeBigUInt64LE(BigInt(size), 40);
    end64.writeBigUInt64LE(BigInt(start), 48);
    const locator = record(20, 'PK\x06\x07');
    locator.writeBigUInt64LE(BigInt(start + size), 8);
    locator.writeUInt32LE(1, 16); // disks
    out.push(end64, locator);
  }
  const end = record(22, 'PK\x05\x06');
  end.writeUInt16LE(Math.min(count, MAX_16), 8);
  end.writeUInt16LE(Math.min(count, MAX_16), 10);
  end.writeUInt32LE(Math.min(size, MAX_32), 12);
  end.writeUInt32LE(Math.min(start, MAX_32), 16);
  return Buffer.concat([...out, end]);
}

// The list entry for one file. Where the file starts moves to an extra field once it is past 4 GB.
export function zipListEntry(shared, label, offset) {
  const far = offset >= MAX_32;
  const head = Buffer.from('PK\x01\x02\x14\x00', 'latin1');
  const fields = Buffer.from(shared);
  const rest = Buffer.alloc(14); // comment, disk, attributes, then where the file starts
  rest.writeUInt32LE(far ? MAX_32 : offset, 10);
  const extra = Buffer.alloc(far ? 12 : 0);
  if (far) {
    head.writeUInt16LE(45, 4);
    fields.writeUInt16LE(45, 0);
    fields.writeUInt16LE(extra.length, 24);
    extra.writeUInt16LE(1, 0);
    extra.writeUInt16LE(8, 2);
    extra.writeBigUInt64LE(BigInt(offset), 4);
  }
  return Buffer.concat([head, fields, rest, label, extra]);
}

// `files` is an async iterable of { name, data }. Yields the bytes of the archive. No one file may
// reach 4 GB.
export async function* zipOut(files, { date = 0 } = {}) {
  const { time, day } = dosTime(date);
  const directory = [];
  let offset = 0;
  for await (const { name, data } of files) {
    const label = Buffer.from(name);
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0); // version needed
    shared.writeUInt16LE(UTF8_NAMES, 2);
    shared.writeUInt16LE(0, 4); // stored
    shared.writeUInt16LE(time, 6);
    shared.writeUInt16LE(day, 8);
    shared.writeUInt32LE(crc32(data), 10);
    shared.writeUInt32LE(data.length, 14);
    shared.writeUInt32LE(data.length, 18);
    shared.writeUInt16LE(label.length, 22);

    yield Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), shared, label]);
    yield data;

    directory.push(zipListEntry(shared, label, offset));
    offset += 30 + label.length + data.length;
  }
  const list = Buffer.concat(directory);
  yield Buffer.concat([list, zipEnd(directory.length, list.length, offset)]);
}
