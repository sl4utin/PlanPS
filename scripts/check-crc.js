import assert from 'node:assert/strict';
import { appendCrc, readStoredZip, storedZip, updateCrc } from '../src/engine/archive.js';

const digits = new TextEncoder().encode('123456789');
const head = updateCrc(0xffffffff, digits.subarray(0, 4));
const suffix = digits.subarray(4);
const checksum = appendCrc(head, updateCrc(0, suffix), suffix.length) ^ 0xffffffff;
assert.equal(checksum >>> 0, 0xcbf43926, 'CRC32 of 123456789');

const data = new Uint8Array(270019);
let seed = 131271;
for (let index = 0; index < data.length; index++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  data[index] = seed >>> 24;
}

const prefix = data.subarray(0, 19);
const lengths = [0, 1, 2, 7, 16, 31, 32, 63, 64, 65, 257, 1024, 4095, 65536, 270000];
const initialValues = [0, 0xffffffff, 0x80000000, 0x00000080, 0x04000000, 0x135aa591];
for (const length of lengths) {
  const tail = data.subarray(prefix.length, prefix.length + length);
  const tailCrc = updateCrc(0, tail);
  for (const initial of initialValues) {
    const start = updateCrc(initial, prefix);
    const combined = appendCrc(start, tailCrc, length);
    assert.equal(combined >>> 0, updateCrc(start, tail) >>> 0, `CRC32 suffix length ${length}, seed ${initial}`);
  }
}

console.log(`Checked ${1 + lengths.length * initialValues.length} CRC32 combinations.`);

const first = new Blob(['plumless']);
const names = ['first.txt', 'collision.txt', 'repeat.txt'];
const archive = await storedZip([
  { name: names[0], blob: first },
  { name: names[1], blob: new Blob(['buckeroo']) },
  { name: names[2], blob: first },
]);
const bytes = new Uint8Array(await archive.arrayBuffer());
const headers = new DataView(bytes.buffer);
const headerSize = 30;
const secondHeader = headerSize + names[0].length + first.size;
const thirdHeader = secondHeader + headerSize + names[1].length + first.size;
const thirdData = thirdHeader + headerSize + names[2].length;
assert.equal(headers.getUint32(14, true), headers.getUint32(secondHeader + 14, true), 'Fixture has a CRC32 collision');

const entries = await readStoredZip(archive, names.length);
assert.deepEqual([...entries.keys()], names, 'ZIP keeps original entry order and names');
assert.equal(entries.get(names[0]), entries.get(names[2]), 'Identical ZIP records share one verified slice');
assert.notEqual(entries.get(names[0]), entries.get(names[1]), 'A CRC32 collision has distinct slices');
const texts = await Promise.all([...entries.values()].map(blob => blob.text()));
assert.deepEqual(texts, ['plumless', 'buckeroo', 'plumless']);

bytes[thirdData + first.size - 1] ^= 1;
await assert.rejects(() => readStoredZip(new Blob([bytes]), names.length), 'Corrupted repeat fails its checksum');
console.log('Checked ZIP entry sharing, CRC32 collision and corrupted repeat.');
