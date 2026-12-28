"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { crc32 } = require("node:zlib");
const { imageZip } = require("../dashboard/year-zip.js");

test("offline annual review ZIP stores exactly five ordered images with matching directory records", async () => {
  const names = ["01-overview.png", "02-cache.png", "03-rhythm.png", "04-tools.png", "05-spending.png"];
  const images = names.map((_, i) => Uint8Array.of(1, 137, 80, 78, 71, 0, 255, i).subarray(1));
  images[2] = new Uint8Array(70000).fill(0xab);
  const offlineZip = vm.runInNewContext(`(${imageZip.toString()})`, { Blob, Uint8Array });
  const blob = offlineZip(images);
  assert.equal(blob.type, "application/zip");
  const zip = Buffer.from(await blob.arrayBuffer());
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  assert.equal(zip.readUInt32LE(end + 4), 0);
  assert.equal(zip.readUInt16LE(end + 8), names.length);
  assert.equal(zip.readUInt16LE(end + 10), names.length);
  assert.equal(zip.readUInt16LE(end + 20), 0);
  const start = zip.readUInt32LE(end + 16);
  assert.equal(start + zip.readUInt32LE(end + 12), end);

  let local = 0;
  let entry = start;
  for (const [index, name] of names.entries()) {
    const image = images[index];
    assert.equal(zip.readUInt32LE(entry), 0x02014b50);
    assert.equal(zip.readUInt32LE(entry + 42), local);
    assert.equal(zip.readUInt16LE(entry + 28), name.length);
    assert.equal(zip.readUInt32LE(entry + 30), 0);
    assert.equal(zip.toString("utf8", entry + 46, entry + 46 + name.length), name);
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    assert.deepEqual(zip.subarray(entry + 6, entry + 32), zip.subarray(local + 4, local + 30));
    assert.equal(zip.readUInt16LE(local + 8), 0);
    assert.equal(zip.readUInt32LE(local + 14), crc32(image));
    assert.equal(zip.readUInt32LE(local + 18), image.length);
    assert.equal(zip.readUInt32LE(local + 22), image.length);
    assert.equal(zip.toString("utf8", local + 30, local + 30 + name.length), name);
    const data = local + 30 + name.length;
    local = data + image.length;
    assert.deepEqual(zip.subarray(data, local), Buffer.from(image));
    entry += 46 + name.length;
  }
  assert.equal(local, start);
  assert.equal(entry, end);
});

test("annual review ZIP rejects an incomplete set", () => {
  assert.throws(() => imageZip([]), RangeError);
  assert.throws(() => imageZip(Array(5)), TypeError);
});
