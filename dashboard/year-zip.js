"use strict";

// The offline report embeds this whole function via toString().
function imageZip(images) {
  const names = ["01-overview.png", "02-cache.png", "03-rhythm.png", "04-tools.png", "05-spending.png"];
  if (images.length !== names.length) throw new RangeError("Expected five review images");

  const table = new Uint32Array(256);
  for (let i = 0; i < table.length; i++) {
    let value = i;
    for (let bit = 0; bit < 8; bit++) {
      value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    }
    table[i] = value;
  }

  // PNGs are already compressed. Store the original bytes as separate Blob parts.
  const files = [];
  const directory = [];
  let offset = 0;
  let directorySize = 0;
  for (const [index, name] of names.entries()) {
    const image = images[index];
    if (!(image instanceof Uint8Array)) throw new TypeError("Expected PNG bytes");
    let crc = 0xffffffff;
    for (const byte of image) crc = (crc >>> 8) ^ table[(crc ^ byte) & 255];

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(12, 0x21, true); // DOS date 1980-01-01
    local.setUint32(14, ~crc, true);
    local.setUint32(18, image.byteLength, true);
    local.setUint32(22, image.byteLength, true);
    local.setUint16(26, name.length, true);
    files.push(local, name, image);

    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true);
    // The version, flags, method, timestamp, CRC, sizes and lengths match.
    new Uint8Array(entry.buffer, 6, 26).set(new Uint8Array(local.buffer, 4));
    entry.setUint32(42, offset, true);
    directory.push(entry, name);
    directorySize += entry.byteLength + name.length;
    offset += local.byteLength + name.length + image.byteLength;
  }

  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, names.length, true);
  end.setUint16(10, names.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...files, ...directory, end], { type: "application/zip" });
}

module.exports = { imageZip };
