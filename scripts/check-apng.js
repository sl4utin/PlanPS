import assert from 'node:assert/strict';
import { hasAnimatedPng } from '../src/engine/apng.js';

const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const encoder = new TextEncoder();
function chunk(type, length) {
  const bytes = new Uint8Array(length + 12);
  new DataView(bytes.buffer).setUint32(0, length);
  bytes.set(encoder.encode(type), 4);
  return bytes;
}

async function probe(parts) {
  const blob = new Blob(parts);
  const ranges = [];
  const animated = await hasAnimatedPng({
    size: blob.size,
    slice(start, end) {
      ranges.push([start, end]);
      return blob.slice(start, end);
    },
  });
  return { animated, ranges };
}

const header = chunk('IHDR', 13);
const control = chunk('acTL', 8);
const image = chunk('IDAT', 20000);
assert.deepEqual(await probe([signature, header, image]), { animated: false, ranges: [[0, 256]] });
assert.deepEqual(await probe([signature, header, control, image]), { animated: true, ranges: [[0, 256]] });
assert.equal((await probe([signature.subarray(0, 4), header])).animated, false);
assert.equal((await probe([signature, header, image, control])).animated, false);
assert.equal((await probe([signature, header, chunk('acTL', 7), image])).animated, false);
assert.equal((await probe([signature, header, control.subarray(0, 12)])).animated, false);
const large = chunk('iCCP', 70000);
const offset = signature.length + header.length + large.length;
const tail = Array.from({ length: 10 }, () => chunk('tEXt', 26));
assert.deepEqual(await probe([signature, header, large, ...tail, control, image]), {
  animated: true, ranges: [[0, 256], [offset, offset + 4096]],
});
assert.equal((await probe([signature, header, large, ...tail, image, control])).animated, false);
assert.equal((await probe([signature, header, large, ...tail, control.subarray(0, 15)])).animated, false);
console.log('Checked short, extended and incomplete APNG header probes.');
