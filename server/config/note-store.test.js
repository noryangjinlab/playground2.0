const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const Y = require('yjs');
const { createNoteStore } = require('./note-store');

const room = 'meeting-room';
const editors = ['admin0106', 'jobs1944', 'khs', 'yarurung'].map(username => ({ username }));
const outsider = { username: 'visitor' };
const content = { type: 'doc', content: [{ type: 'paragraph' }] };
const forbidden = { status: 403 };

async function setup(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'meeting-room-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createNoteStore(directory);
  await store.ensureMeetingRoom();
  return { directory, store };
}

function replica(note) {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(note.state, 'base64'));
  return doc;
}

function updateFrom(note, edit) {
  const doc = replica(note);
  const before = Y.encodeStateVector(doc);
  edit(doc.getXmlFragment('body'));
  return Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString('base64');
}

test('all room editors can concurrently edit the same descendant without overwriting one another', async t => {
  const { directory, store } = await setup(t);
  await store.ensureUserFolder('khs');
  const root = (await store.list()).find(item => item.id === room);
  assert.equal(root.title, '회의실');
  assert.equal(root.parentId, null);
  assert.deepEqual(root.editors, editors.map(actor => actor.username));
  await store.save({ id: 'agenda', parentId: room, title: 'Agenda', content }, editors[1]);
  await store.save({ id: 'draft', parentId: 'agenda', title: 'Draft', content }, editors[2]);
  const initial = await store.read('draft');
  assert.equal(await store.read('draft', initial.revision), null);
  assert.deepEqual((await store.list(room)).find(item => item.id === 'draft').editors, root.editors);

  const updates = editors.map(actor => updateFrom(initial, body => {
    const text = new Y.XmlText();
    text.insert(0, actor.username);
    body.get(0).insert(0, [text]);
  }));
  const icon = '/images/icon/file_lines.png';
  await store.sync(room, { icon }, editors[3]);
  assert.equal((await store.read(room)).icon, icon);
  await Promise.all([
    store.sync('draft', { update: updates[0] }, editors[0]),
    store.sync('draft', { update: updates[1], title: 'Revised draft' }, editors[1]),
    store.sync('draft', { update: updates[2] }, editors[2]),
    store.sync('draft', { update: updates[3], icon }, editors[3]),
  ]);
  const restarted = createNoteStore(directory);
  await restarted.ensureMeetingRoom();
  const saved = await restarted.read('draft', initial.revision);
  const paragraph = replica(saved).getXmlFragment('body').get(0);
  for (const actor of editors) assert.match(paragraph.toString(), new RegExp(actor.username));
  assert.equal(saved.title, 'Revised draft');
  assert.equal(saved.icon, icon);
  await store.sync('draft', { update: updates[0] }, editors[0]);
  assert.equal(await restarted.read('draft', saved.revision), null);

  await assert.rejects(store.sync('draft', { title: 'Unauthorized' }, outsider), forbidden);
  await assert.rejects(store.save({ id: 'other', parentId: 'agenda', content }, outsider), forbidden);
  await assert.rejects(store.deleteTree('draft', outsider), forbidden);
  await assert.rejects(store.assertEditable('draft', null), forbidden);
  await assert.rejects(store.assertEditable('user-khs', editors[1]), forbidden);
  await store.assertEditable('user-khs', editors[2]);
});

test('deleting a shared page removes its document link and ignores a delayed insertion of that link', async t => {
  const { store } = await setup(t);
  await store.save({ id: 'child', parentId: room, content }, editors[1]);
  const initial = await store.read(room);
  const addChildLink = note => updateFrom(note, body => {
    const link = new Y.XmlElement('childPageBlock');
    link.setAttribute('noteId', 'child');
    body.insert(1, [link]);
  });
  await store.sync(room, { update: addChildLink(initial) }, editors[0]);
  const linked = await store.read(room);
  assert.equal(replica(linked).getXmlFragment('body').length, 2);
  await store.deleteTree('child', editors[2]);
  await store.sync(room, { update: addChildLink(linked) }, editors[1]);
  assert.equal(replica(await store.read(room)).getXmlFragment('body').length, 1);
  await assert.rejects(store.sync('child', { title: 'Deleted' }, editors[1]), { status: 404 });
});
