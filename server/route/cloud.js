const express = require('express');
const fs = require('fs-extra');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');

const { isAdmin } = require('../config/env');

const validId = /^[a-f0-9-]{36}$/;
function accountKey(user) {
  return createHash('sha256').update(JSON.stringify([user.username, user.id ?? user.password])).digest('hex');
}

async function hasFolder(folder) {
  try {
    return (await fs.lstat(folder)).isDirectory();
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

module.exports = function cloud(root = path.join(__dirname, '../data/cloud'), db = require('../config/db'), limit = 20 * 1024 ** 3) {
  const router = express.Router();

  async function findUser(username) {
    const [rows] = await db.execute('SELECT * FROM users WHERE username = ?', [username]);
    return rows[0];
  }

  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });

  async function verifySession(req, res, next) {
    const { username, cloudKey } = req.session || {};
    const user = username && cloudKey && await findUser(username);
    if (!user || accountKey(user) !== cloudKey)
      return res.status(401).json({ message: username ? '다시 로그인해 주세요.' : '로그인 후 이용해 주세요.' });
    next();
  }

  // Admins can provision accounts even if they have no personal folder.
  router.use('/admin', (req, res, next) => {
    if (!isAdmin(req.session)) return res.status(403).json({ message: '관리자 권한이 필요합니다.' });
    return verifySession(req, res, next);
  });

  async function settings(folder) {
    try {
      const saved = await fs.readJson(path.join(folder, 'settings.json'));
      if (!Number.isSafeInteger(saved.limit) || saved.limit <= 0 || typeof saved.uploadAllowed !== 'boolean')
        throw new Error('Invalid cloud settings');
      return { limit: saved.limit, uploadAllowed: saved.uploadAllowed };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return { limit, uploadAllowed: true };
    }
  }

  function summary(state) {
    const { used, limit, uploadAllowed, files, folders } = state;
    // A stale confirmation must not delete a different set of files of the same size.
    const revision = createHash('sha256').update(JSON.stringify([folders, files])).digest('hex');
    return { ready: true, used, limit, uploadAllowed, fileCount: files.length, folderCount: folders.length, revision };
  }

  router.get('/admin/folders', async (req, res) => {
    const [users] = await db.execute('SELECT * FROM users ORDER BY username');
    const members = [];
    for (const user of users) {
      const { username, name, nickname } = user;
      const folder = path.join(root, accountKey(user));
      const state = await hasFolder(folder) ? summary(await inventory(folder)) : { ready: false };
      members.push({ username, name, nickname, ...state });
    }
    res.json({ members });
  });

  async function targetMember(req, res, next) {
    const { username } = req.body || {};
    if (typeof username !== 'string' || !username.trim())
      return res.status(400).json({ message: '회원을 선택해 주세요.' });
    const user = await findUser(username);
    if (!user || user.username !== username) return res.status(404).json({ message: '등록된 회원을 찾을 수 없습니다.' });
    req.folder = path.join(root, accountKey(user));
    next();
  }

  router.post('/admin/folders', targetMember, async (req, res) => {
    let created = true;
    try {
      await fs.ensureDir(root);
      await fs.mkdir(req.folder);
    } catch (error) {
      if (error.code !== 'EEXIST' || !await hasFolder(req.folder)) {
        console.error('회원 폴더 생성 실패', error.code);
        return res.status(500).json({ message: '폴더를 생성하지 못했습니다. 서버 저장 경로와 쓰기 권한을 확인해 주세요.' });
      }
      created = false;
    }
    res.status(created ? 201 : 200).json({
      message: created ? '개인 폴더를 생성했습니다.' : '이미 생성된 폴더입니다.',
      state: summary(await inventory(req.folder)),
    });
  });

  router.patch('/admin/folders', targetMember, mutate(async (req, state, temp) => {
    const { uploadAllowed, limit: newLimit } = req.body;
    if (uploadAllowed === undefined && newLimit === undefined)
      return [400, '변경할 설정을 선택해 주세요.'];
    if (uploadAllowed !== undefined && typeof uploadAllowed !== 'boolean')
      return [400, '업로드 권한을 확인해 주세요.'];
    if (newLimit !== undefined && (!Number.isSafeInteger(newLimit) || newLimit <= 0))
      return [400, '저장 용량은 0보다 큰 값으로 입력해 주세요.'];
    const next = { uploadAllowed: uploadAllowed ?? state.uploadAllowed, limit: newLimit ?? state.limit };
    const staged = path.join(temp, 'settings.json');
    await fs.writeJson(staged, next);
    await fs.rename(staged, path.join(req.folder, 'settings.json'));
    return [200, { state: summary({ ...state, ...next }), message: '저장 공간 설정을 변경했습니다.' }];
  }));

  router.delete('/admin/folders', targetMember, mutate(async (req, state, temp) => {
    const { expected } = req.body;
    if (!expected || expected.revision !== summary(state).revision || expected.used !== state.used || expected.fileCount !== state.files.length ||
        expected.folderCount !== state.folders.length)
      return [409, '폴더 내용이 변경되었습니다. 새로고침 후 다시 확인해 주세요.'];
    // Detach only this member's directory before the work directory is cleaned up.
    await fs.rename(req.folder, path.join(temp, 'deleted'));
    return [200, { state: { ready: false }, message: '개인 폴더와 저장된 파일을 삭제했습니다.' }];
  }));

  router.use(verifySession, async (req, res, next) => {
    req.folder = path.join(root, req.session.cloudKey);
    if (!await hasFolder(req.folder))
      return res.status(403).json({ message: '아직 개인 폴더가 없습니다. 관리자에게 폴더 생성을 요청한 뒤 새로 고침을 눌러 주세요.' });
    next();
  });

  // Keep existing UUID directories flat on disk. Older files belong to the root.
  async function inventory(folder) {
    const files = [], folders = [];
    for (const id of await fs.readdir(folder)) {
      if (!validId.test(id)) continue;
      try {
        const item = await fs.readJson(path.join(folder, id, 'info.json'));
        if (item.id !== id) throw new Error('Cloud entry ID does not match directory');
        if (item.kind === 'folder') folders.push(item);
        else files.push(item);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    files.sort((a, b) => b.time - a.time);
    folders.sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }));
    return { files, folders, used: files.reduce((sum, file) => sum + file.size, 0), ...await settings(folder) };
  }

  router.get('/', async (req, res) => res.json(await inventory(req.folder)));

  // Serialize parent checks and quota changes, including recursive deletion.
  function mutate(action) {
    return async (req, res) => {
      // Keep the per-member lock outside the folder so deletion cannot release it early.
      const temp = req.folder + '.work';
      if (!await hasFolder(req.folder)) return res.status(404).json({ message: '개인 폴더를 찾을 수 없습니다.' });
      try {
        await fs.mkdir(temp);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        return res.status(409).json({ message: '다른 작업이 끝나면 다시 시도하세요.' });
      }
      let result;
      try {
        if (!await hasFolder(req.folder)) return res.status(404).json({ message: '개인 폴더를 찾을 수 없습니다.' });
        result = await action(req, await inventory(req.folder), temp);
      } finally {
        await fs.remove(temp);
      }
      const [status, body] = result;
      if (status === 204) return res.sendStatus(204);
      res.status(status).json(typeof body === 'string' ? { message: body } : body);
    };
  }

  async function createEntry(req, temp, fields) {
    const entry = { id: randomUUID(), time: Date.now(), ...fields };
    const stage = path.join(temp, 'entry');
    await fs.mkdir(stage);
    if (entry.kind !== 'folder') await pipeline(req, fs.createWriteStream(path.join(stage, 'content')));
    await fs.writeJson(path.join(stage, 'info.json'), entry);
    await fs.rename(stage, path.join(req.folder, entry.id));
    return [201, entry];
  }

  function validName(name) {
    return typeof name === 'string' && name.trim() && name.length <= 255 && !/[\\/\x00-\x1f]/.test(name);
  }

  function hasParent(folders, parentId) {
    return parentId === 'root' || folders.some(folder => folder.id === parentId);
  }

  router.post('/folders', mutate(async (req, { folders, uploadAllowed }, temp) => {
    if (!uploadAllowed) return [403, '업로드 권한이 없습니다.'];
    const { name, parentId = 'root' } = req.body || {};
    if (!validName(name) || ['.', '..'].includes(name.trim())) return [400, '폴더 이름을 확인해 주세요.'];
    if (!hasParent(folders, parentId)) return [404, '상위 폴더를 찾을 수 없습니다.'];
    if (folders.some(folder => folder.parentId === parentId && folder.name === name.trim()))
      return [409, '같은 이름의 폴더가 있습니다.'];
    return createEntry(req, temp, { kind: 'folder', name: name.trim(), parentId });
  }));

  router.put('/', mutate(async (req, { used, folders, limit, uploadAllowed }, temp) => {
    if (!uploadAllowed) return [403, '업로드 권한이 없습니다.'];
    const { name, parentId = 'root' } = req.query;
    const size = Number(req.headers['content-length']);
    if (!req.is('application/octet-stream') || !Number.isSafeInteger(size) || size < 0 || !validName(name))
      return [400, '파일 이름과 크기를 확인해 주세요.'];
    if (!hasParent(folders, parentId)) return [404, '업로드할 폴더를 찾을 수 없습니다.'];
    if (used + size > limit) return [413, '남은 저장 공간이 부족합니다.'];
    return createEntry(req, temp, { name, size, parentId });
  }));

  router.param('id', async (req, res, next, id) => {
    if (validId.test(id)) {
      req.entry = path.join(req.folder, id);
      if (await fs.pathExists(path.join(req.entry, 'info.json'))) return next();
    }
    res.status(404).json({ message: '파일을 찾을 수 없습니다.' });
  });
  router.get('/:id', async (req, res) => {
    const { name, kind } = await fs.readJson(path.join(req.entry, 'info.json'));
    if (kind === 'folder') return res.sendStatus(404);
    res.attachment(name).type('application/octet-stream').sendFile(path.join(req.entry, 'content'));
  });
  router.patch('/:id', mutate(async (req, { files, folders }, temp) => {
    const item = [...folders, ...files].find(entry => entry.id === req.params.id);
    if (!item) return [404, '항목을 찾을 수 없습니다.'];
    const { parentId = item.parentId || 'root', name = item.name } = req.body || {};
    if (!validName(name) || ['.', '..'].includes(name.trim())) return [400, '이름을 확인해 주세요.'];
    if (!hasParent(folders, parentId)) return [404, '대상 폴더를 찾을 수 없습니다.'];

    if (item.kind === 'folder') {
      const parents = new Map(folders.map(folder => [folder.id, folder.parentId]));
      for (let id = parentId; id && id !== 'root'; id = parents.get(id)) {
        if (id === item.id) return [409, '자기 자신이나 하위 폴더로 이동할 수 없습니다.'];
      }
      if (folders.some(folder => folder.id !== item.id && folder.parentId === parentId && folder.name === name.trim()))
        return [409, '같은 이름의 폴더가 있습니다.'];
    }

    // The UUID and contents stay in place. Publish the new metadata atomically.
    const updated = { ...item, parentId, name: name === item.name ? name : name.trim() };
    const staged = path.join(temp, 'info.json');
    await fs.writeJson(staged, updated);
    await fs.rename(staged, path.join(req.entry, 'info.json'));
    return [200, updated];
  }));

  router.delete('/:id', mutate(async (req, { files, folders }) => {
    const id = req.params.id;
    if (files.some(file => file.id === id)) {
      await fs.remove(req.entry);
      return [204];
    }
    if (!folders.some(folder => folder.id === id)) return [404, '폴더를 찾을 수 없습니다.'];

    // Only traverse the current member's inventory, never paths supplied by the client.
    const children = new Map();
    for (const folder of folders) {
      if (!children.has(folder.parentId)) children.set(folder.parentId, []);
      children.get(folder.parentId).push(folder.id);
    }
    const subtree = new Set([id]);
    for (const parent of subtree) {
      for (const child of children.get(parent) || []) subtree.add(child);
    }
    const contents = files.filter(file => subtree.has(file.parentId));
    const expected = req.body?.expected;
    if (expected && (expected.folders !== subtree.size - 1 || expected.files !== contents.length))
      return [409, '폴더 내용이 변경되었습니다. 목록을 확인한 뒤 다시 삭제해 주세요.'];

    // Remove children first so a failed deletion leaves the remainder accessible.
    for (const file of contents) await fs.remove(path.join(req.folder, file.id));
    for (const folderId of [...subtree].reverse()) await fs.remove(path.join(req.folder, folderId));
    return [204];
  }));
  return router;
};
module.exports.accountKey = accountKey;
