import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultName, droppedEntries, mb, sortedEntries, uploadEntries } from './cloudFiles.js';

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
  assert.equal(mb(20 * 1024 ** 3), '20,480');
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

test('inline creation suggests unused names without changing extensions', () => {
  const entries = ['새 폴더', '새 폴더 (2)', '새 텍스트 문서.txt'].map(name => ({ name }));
  assert.equal(defaultName(entries, true), '새 폴더 (3)');
  assert.equal(defaultName(entries, false), '새 텍스트 문서 (2).txt');
});

test('progress accumulates bytes across folders and files', async () => {
  const nested = [{ name: 'one', size: 9 }];
  const entries = [
    { name: 'folder', isDirectory: true, createReader: () => ({ readEntries: cb => cb(nested.splice(0)) }) },
    { name: 'two', size: 3 },
  ];
  const states = [];
  await uploadEntries(entries, 'root', async (file, parent, report) => report(file.size - 1),
    async () => ({ id: 'folder' }), new AbortController().signal, state => states.push(state));
  assert.deepEqual(states.map(state => state.loaded), [0, 8, 9, 9, 11, 12]);
  assert.ok(states.every(state => state.total === 12 && state.count === 2));
  assert.equal(states.at(-1).complete, true);
});
