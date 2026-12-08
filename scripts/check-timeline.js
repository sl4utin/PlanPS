import assert from 'node:assert/strict';
import { animationPlaybackTime, frameAtTime, frameEndTimes } from '../src/engine/animation.js';
import { DocumentHistory } from '../src/engine/document.js';

const ends = frameEndTimes([37, 120, 45, 80].map(delay => ({ delay })));
assert.deepEqual(ends, [37, 157, 202, 282]);
for (const [time, index] of [[0, 0], [36, 0], [37, 1], [156, 1], [157, 2], [202, 3], [282, 3]]) {
  assert.equal(frameAtTime(ends, time), index, `Frame at ${time} ms`);
}
assert.equal(frameAtTime([], 0), -1);
assert.equal(frameAtTime([55], 55), 0);

for (const [elapsed, repeats, time] of [[36.8, 1, 36], [282, 1, 282], [282, 2, 0], [564, 2, 282],
  [851, 2, 282], [851, 0, 5], [282, 0, 0], [563.9, 2, 281]]) {
  assert.equal(animationPlaybackTime(elapsed, 282, repeats), time, `Playback at ${elapsed} ms`);
}
assert.equal(animationPlaybackTime(0, 0, 0), 0);

console.log('Checked timeline boundaries, wrapping playback and finite repetitions.');

const draft = (index, surface) => ({ index, layers: surface ? [{ surface }] : [], groups: [], selections: [] });
const shared = { width: 4096, height: 4096 };
const history = new DocumentHistory(draft(0, shared));
for (let index = 1; index <= 45; index++) history.commit(draft(index, shared));
assert.equal(history.past.length, 40);
for (let step = 0; step < 40; step++) history.undo();
assert.equal(history.state.index, 5);
for (let step = 0; step < 40; step++) history.redo();
assert.equal(history.state.index, 45);

const large = new DocumentHistory(draft(0, { width: 4096, height: 4096 }));
large.commit(draft(1, { width: 4096, height: 2048 }));
large.commit(draft(2, { width: 2048, height: 2048 }));
large.commit(draft(3));
assert.deepEqual(large.past.map(state => state.index), [1, 2]);
large.undo();
large.commit(draft(4));
assert.deepEqual(large.future, []);

console.log('Checked the shared history depth, distinct raster budget and redo branching.');
