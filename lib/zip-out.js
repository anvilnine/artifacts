// Writes a zip one file at a time, without compressing. The files of a zip site can be 100 MB together,
// and packing them in memory would stall every other request while it ran.

import zlib from 'node:zlib';

const UTF8_NAMES = 0x0800;

function dosTime(date) {
  const d = new Date(Math.max(date, Date.UTC(1980, 0, 1)));
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    day: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

// `files` is an async iterable of { name, data }. Yields the bytes of the archive. The caller keeps
// it under the limits of a plain zip: 65,535 files and 4 GB.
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
    shared.writeUInt32LE(zlib.crc32(data), 10);
    shared.writeUInt32LE(data.length, 14);
    shared.writeUInt32LE(data.length, 18);
    shared.writeUInt16LE(label.length, 22);

    yield Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), shared, label]);
    yield data;

    const rest = Buffer.alloc(14); // comment, disk, attributes, then where the file starts
    rest.writeUInt32LE(offset, 10);
    directory.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), shared, rest, label);
    offset += 30 + label.length + data.length;
  }
  const list = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(directory.length / 4, 8);
  end.writeUInt16LE(directory.length / 4, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(offset, 16);
  yield Buffer.concat([list, end]);
}
