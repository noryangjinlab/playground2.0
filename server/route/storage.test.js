const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('fs-extra');
const path = require('node:path');
const cloud = require('./cloud');
const reviews = require('./idiocritic');

test('admin provisioning, member storage and review uploads', async t => {
  const root = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'storage-test-'));
  const app = express();
  app.use(express.json());
  const users = [
    { username: 'one', id: 1, name: 'One', nickname: 'First', password: 'hidden' },
    { username: 'two', name: 'Two', nickname: 'Second', password: 'hidden' },
  ];
  const administrator = { username: process.env.ADMIN_ID || 'admin0106', id: 7 };
  const db = {
    async execute(sql, params) {
      assert.match(sql, /FROM users/);
      return [params ? [...users, administrator].filter(user => user.username === params[0]) : users];
    },
  };
  app.use((req, res, next) => {
    const member = users.find(user => user.username === req.get('member'));
    if (req.get('admin')) req.session = { username: administrator.username, cloudKey: req.get('admin') === 'yes' ? cloud.accountKey(administrator) : 'stale' };
    else if (member) req.session = { username: member.username, cloudKey: cloud.accountKey(member) };
    next();
  });
  const storage = path.join(root, 'files');
  app.use('/files', cloud(storage, db, 4));
  app.use('/reviews', reviews(root, path.join(root, 'photos')));
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => { server.close(); await fs.remove(root); });
  await require('node:events').once(server, 'listening');
  const request = (url, options) => fetch('http://127.0.0.1:' + server.address().port + url, options);
  const headers = { member: 'one', 'Content-Type': 'application/octet-stream' };
  const put = () => request('/files?name=test', { method: 'PUT', headers, body: 'abcd' });
  assert.equal((await request('/files')).status, 401);
  const admin = { admin: 'yes', 'Content-Type': 'application/json' };
  const folders = '/files/admin/folders';
  const create = (username, actor = admin) => request(folders, {
    method: 'POST', headers: actor, body: JSON.stringify({ username }),
  });
  const list = async () => (await request(folders, { headers: admin })).json();

  assert.equal((await request(folders, { headers })).status, 403);
  assert.equal((await create('one', { ...headers, 'Content-Type': 'application/json' })).status, 403);
  assert.equal((await create('missing')).status, 404);
  assert.equal((await request('/files', { headers })).status, 403);
  assert.equal((await put()).status, 403);
  assert.equal((await request('/files/folders', { method: 'POST', headers: { member: 'one' } })).status, 403);
  assert.deepEqual((await list()).members, [
    { username: 'one', name: 'One', nickname: 'First', ready: false },
    { username: 'two', name: 'Two', nickname: 'Second', ready: false },
  ]);
  assert.equal(await fs.pathExists(storage), false);
  assert.equal((await create('one')).status, 201);
  assert.deepEqual((await list()).members.map(member => member.ready), [true, false]);

  const first = await put();
  assert.equal(first.status, 201);
  const file = '/files/' + (await first.json()).id;
  assert.equal((await create('one')).status, 200);
  assert.equal((await put()).status, 413);
  assert.equal((await request(file, { headers: { member: 'two' } })).status, 403);
  assert.equal((await request(file, { method: 'DELETE', headers: { member: 'two' } })).status, 403);
  assert.equal((await create('two')).status, 201);
  assert.equal((await request(file, { headers: { member: 'two' } })).status, 404);
  assert.equal(await (await request(file, { headers })).text(), 'abcd');
  assert.equal((await request(file, { method: 'DELETE', headers })).status, 204);
  assert.equal((await (await request('/files', { headers })).json()).used, 0);
  const mkdir = (name, parentId, member = 'one') => request('/files/folders', {
    method: 'POST', headers: { member, 'Content-Type': 'application/json' }, body: JSON.stringify({ name, parentId }),
  });
  const parent = await (await mkdir('자료')).json();
  assert.equal(parent.parentId, 'root');
  assert.equal((await mkdir('자료')).status, 409);
  assert.equal((await mkdir('자료', parent.id, 'two')).status, 404);
  const child = await (await mkdir('사진', parent.id)).json();
  assert.equal(child.parentId, parent.id);
  const remove = (id, expected, member = 'one') => request('/files/' + id, {
    method: 'DELETE', headers: { member, 'Content-Type': 'application/json' },
    body: JSON.stringify({ expected }),
  });
  const empty = { folders: 0, files: 0 };
  assert.equal((await remove(parent.id, empty)).status, 409);
  assert.equal((await request('/files/' + child.id, { headers })).status, 404);
  const nestedUpload = () => request('/files?name=nested&parentId=' + child.id, { method: 'PUT', headers, body: 'xyz' });
  const nested = await (await nestedUpload()).json();
  assert.equal(nested.parentId, child.id);
  assert.equal((await put()).status, 413);
  assert.equal((await remove(child.id, empty)).status, 409);
  const inventory = await (await request('/files', { headers })).json();
  assert.equal(inventory.folders.length, 2);
  assert.equal(inventory.files[0].parentId, child.id);
  assert.equal(inventory.used, 3);
  const update = (id, fields, member = 'one') => request('/files/' + id, {
    method: 'PATCH', headers: { member, 'Content-Type': 'application/json' }, body: JSON.stringify(fields),
  });
  assert.equal((await update(parent.id, { parentId: child.id })).status, 409);
  assert.equal((await update(parent.id, { parentId: parent.id })).status, 409);
  assert.equal((await update(nested.id, { parentId: 'root' }, 'two')).status, 404);
  const other = await (await mkdir('비공개', 'root', 'two')).json();
  assert.equal((await update(nested.id, { parentId: other.id })).status, 404);
  assert.equal((await update(nested.id, { name: '../bad' })).status, 400);
  assert.equal((await update(child.id, { parentId: 'root', name: '자료' })).status, 409);
  assert.equal((await update(child.id, { parentId: 'root' })).status, 200);
  const moved = await (await update(nested.id, { parentId: parent.id, name: '이동.txt', size: 0 })).json();
  assert.equal(moved.name, '이동.txt');
  assert.equal(moved.size, 3);
  assert.equal(await (await request('/files/' + nested.id, { headers })).text(), 'xyz');
  const afterMove = await (await request('/files', { headers })).json();
  assert.equal(afterMove.files[0].parentId, parent.id);
  assert.equal(afterMove.used, 3);
  assert.equal((await remove(parent.id, empty)).status, 409);
  assert.equal((await update(nested.id, { parentId: 'root' })).status, 200);
  // A selected subtree can include both direct files and deeply nested ones.
  assert.equal((await update(child.id, { parentId: parent.id })).status, 200);
  const leaf = await (await mkdir('하위 폴더', child.id)).json();
  const sibling = await (await mkdir('사진')).json();
  const uploadByte = async parentId => (await request('/files?name=a&parentId=' + parentId, {
    method: 'PUT', headers, body: 'a',
  })).json();
  assert.equal((await remove(nested.id)).status, 204);
  const directFile = await uploadByte(parent.id);
  const deepFile = await uploadByte(leaf.id);
  const keepFile = await uploadByte(sibling.id);
  const expected = { folders: 2, files: 2 };
  assert.equal((await remove('root')).status, 404);
  assert.equal((await remove(parent.id, expected, 'two')).status, 404);
  assert.equal((await remove(parent.id, { folders: 2, files: 1 })).status, 409);
  assert.equal((await remove(parent.id, expected)).status, 204);
  for (const entry of [parent, child, leaf, directFile, deepFile]) {
    assert.equal(await fs.pathExists(path.join(storage, cloud.accountKey(users[0]), entry.id)), false);
  }
  const remaining = await (await request('/files', { headers })).json();
  assert.deepEqual(remaining.folders, [sibling]);
  assert.deepEqual(remaining.files, [keepFile]);
  assert.equal(remaining.used, 1);
  assert.equal(await (await request('/files/' + keepFile.id, { headers })).text(), 'a');
  const otherFiles = await (await request('/files', { headers: { member: 'two' } })).json();
  assert.deepEqual(otherFiles.folders, [other]);
  assert.equal((await nestedUpload()).status, 404);
  assert.equal((await remove(sibling.id)).status, 204);

  const manage = (method, fields, actor = admin) => request(folders, {
    method, headers: actor, body: JSON.stringify({ username: 'one', ...fields }),
  });
  const memberHeaders = { member: 'one', 'Content-Type': 'application/json' };
  const current = async () => (await request('/files', { headers })).json();
  assert.equal((await manage('PATCH', { limit: 100 }, memberHeaders)).status, 403);
  assert.equal((await manage('DELETE', {}, memberHeaders)).status, 403);
  assert.equal((await manage('PATCH', { limit: 100 }, { ...admin, admin: 'stale' })).status, 401);
  for (const fields of [{ limit: 0 }, { limit: -4 }, { limit: 1.5 }, { uploadAllowed: 'true' }, {}])
    assert.equal((await manage('PATCH', fields)).status, 400);

  assert.equal((await manage('PATCH', { limit: 8 })).status, 200);
  assert.equal((await put()).status, 201);
  const saved = await (await put()).json();
  assert.equal((await current()).used, 8);
  assert.equal((await manage('PATCH', { limit: 2 })).status, 200);
  assert.equal((await current()).limit, 2);
  assert.equal((await put()).status, 413);
  assert.equal((await current()).used, 8);
  assert.equal((await manage('PATCH', { uploadAllowed: false })).status, 200);
  assert.equal((await manage('PATCH', { limit: 20 })).status, 200);
  assert.equal((await current()).uploadAllowed, false);
  assert.equal((await put()).status, 403);
  assert.equal((await mkdir('권한 없음')).status, 403);
  assert.equal(await (await request('/files/' + saved.id, { headers })).text(), 'abcd');
  assert.equal((await manage('PATCH', { uploadAllowed: true })).status, 200);
  assert.equal((await put()).status, 201);
  const old = (await list()).members[0];
  assert.equal(old.used, 12);
  assert.equal(old.fileCount, 3);
  assert.equal(old.limit, 20);
  assert.equal((await update(saved.id, { name: '변경' })).status, 200);
  assert.equal((await manage('DELETE', { expected: old })).status, 409);
  const target = (await list()).members[0];
  assert.equal((await manage('DELETE', { expected: target })).status, 200);
  assert.equal((await request('/files', { headers })).status, 403);
  assert.equal((await put()).status, 403);
  assert.equal((await manage('PATCH', { limit: 5 })).status, 404);
  assert.equal(await fs.pathExists(path.join(storage, cloud.accountKey(users[0]))), false);
  assert.equal((await list()).members[1].limit, 4);
  assert.equal((await list()).members[1].folderCount, 1);
  assert.equal((await create('one')).status, 201);
  assert.equal((await current()).used, 0);
  assert.equal((await current()).limit, 4);

  const body = new FormData();
  body.set('title', 'album');
  body.set('category', 'album');
  body.set('rating', '0.5');
  body.set('photo', new Blob([Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64')]), 'cover.gif');
  const created = await request('/reviews', { method: 'POST', headers: { admin: 'yes' }, body });
  assert.equal(created.status, 201);
  const { review } = await created.json();
  assert.equal(review.rating, 0.5);
  assert.equal((await request('/reviews/photos/' + review.photo)).status, 200);
  body.delete('photo');
  body.set('rating', '9.25');
  const patch = () => request('/reviews/' + review.id, { method: 'PATCH', headers: { admin: 'yes' }, body });
  assert.equal((await patch()).status, 400);
  body.set('rating', '10');
  assert.equal((await (await patch()).json()).review.photo, review.photo);
  body.set('remove', 'true');
  assert.equal((await patch()).status, 200);
  assert.equal(await fs.pathExists(path.join(root, 'photos', review.photo)), false);
});
