const test = require('node:test');
const assert = require('node:assert');
const { mergeFiles } = require('../src/renderer/file-queue.js');

test('mergeFiles appends new files and keeps order', () => {
  const existing = [{ path: 'C:/a.txt', name: 'a.txt', size: 1 }];
  const incoming = [{ path: 'C:/b.txt', name: 'b.txt', size: 2 }];
  assert.deepEqual(mergeFiles(existing, incoming).map((f) => f.path), ['C:/a.txt', 'C:/b.txt']);
});

test('mergeFiles drops duplicates by exact path', () => {
  const existing = [{ path: 'C:/a.txt', name: 'a.txt', size: 1 }];
  const incoming = [
    { path: 'C:/a.txt', name: 'a.txt', size: 1 },
    { path: 'C:/A.txt', name: 'A.txt', size: 3 }
  ];
  assert.deepEqual(mergeFiles(existing, incoming).map((f) => f.path), ['C:/a.txt', 'C:/A.txt']);
});

test('mergeFiles does not mutate the existing array', () => {
  const existing = [{ path: 'C:/a.txt', name: 'a.txt', size: 1 }];
  mergeFiles(existing, [{ path: 'C:/b.txt', name: 'b.txt', size: 2 }]);
  assert.equal(existing.length, 1);
});
