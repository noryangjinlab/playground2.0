import { test } from 'node:test';
import assert from 'node:assert/strict';
import { droppedEntries, mb, sortedEntries, uploadEntries } from './cloudFiles.js';

test('sorts files numerically and keeps folders first', () => {
  const items = [
    { name: 'file10.jpg', size: 3, time: 1 },
    { name: '자료', kind: 'folder' },
    { name: 'file2.zip', size: 2, time: 2 },
  ];
  const names = (key, descending) => sortedEntries(items, { key, descending }).map(item => item.name);
  assert.deepEqual(names('name'), ['자료', 'file2.zip', 'file10.jpg']);
  assert.deepEqual(names('type'), ['자료', 'file10.jpg', 'file2.zip']);
  assert.deepEqual(names('size', true), ['자료', 'file10.jpg', 'file2.zip']);
  assert.deepEqual(names('time', true), ['자료', 'file2.zip', 'file10.jpg']);
  assert.equal(mb(1258291), '1.2');
  assert.equal(mb(20 * 1024 ** 3), '20480');
});

test('folder drops preserve nested paths, empty folders and multiple batches', async () => {
  const file = name => ({ isFile: true, file: resolve => resolve({ name }) });
  const dir = (name, ...batches) => ({
    name, isDirectory: true,
    createReader: () => ({ readEntries: resolve => resolve(batches.shift() || []) }),
  });
  const folder = dir('자료', [file('a'), dir('하위', [file('b')])], [dir('빈 폴더'), file('c')]);
  const entries = droppedEntries({ items: [
    { kind: 'file', webkitGetAsEntry: () => folder },
    { kind: 'file', getAsFile: () => ({ name: 'd' }) },
  ] });
  const paths = [];
  await uploadEntries(entries, 'target', async (item, parent) => paths.push(parent + '/' + item.name),
    async (name, parent) => {
      const id = parent + '/' + name;
      paths.push(id + '/');
      return { id };
    }, new AbortController().signal);
  assert.deepEqual(paths, ['target/자료/', 'target/자료/a', 'target/자료/하위/', 'target/자료/하위/b',
    'target/자료/빈 폴더/', 'target/자료/c', 'target/d']);
});
