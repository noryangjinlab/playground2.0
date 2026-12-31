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

  // Admins can provision accounts even if they have no personal folder.
  router.use('/admin', (req, res, next) => {
    if (!isAdmin(req.session)) return res.status(403).json({ message: '관리자 권한이 필요합니다.' });
    next();
  });

  router.get('/admin/folders', async (req, res) => {
    const [users] = await db.execute('SELECT * FROM users ORDER BY username');
    const members = [];
    for (const user of users) {
      const { username, name, nickname } = user;
      const ready = await hasFolder(path.join(root, accountKey(user)));
      members.push({ username, name, nickname, ready });
    }
    res.json({ members });
  });

  router.post('/admin/folders', async (req, res) => {
    const { username } = req.body || {};
    if (typeof username !== 'string' || !username.trim())
      return res.status(400).json({ message: '회원을 선택해 주세요.' });
    const user = await findUser(username);
    if (!user) return res.status(404).json({ message: '등록된 회원을 찾을 수 없습니다.' });

    const folder = path.join(root, accountKey(user));
    try {
      await fs.ensureDir(root);
      await fs.mkdir(folder);
      return res.status(201).json({ message: user.username + ' 회원의 폴더를 생성했습니다.' });
    } catch (error) {
      if (error.code === 'EEXIST' && await hasFolder(folder))
        return res.json({ message: '이미 생성된 폴더입니다.' });
      console.error('회원 폴더 생성 실패', error.code);
      return res.status(500).json({ message: '폴더를 생성하지 못했습니다. 서버 저장 경로와 쓰기 권한을 확인해 주세요.' });
    }
  });

  router.use(async (req, res, next) => {
    const { username, cloudKey } = req.session || {};
    const user = username && cloudKey && await findUser(username);
    if (!user || accountKey(user) !== cloudKey)
      return res.status(401).json({ message: username ? '다시 로그인해 주세요.' : '로그인 후 이용해 주세요.' });
    req.folder = path.join(root, cloudKey);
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
    return { files, folders, used: files.reduce((sum, file) => sum + file.size, 0), limit };
  }

  router.get('/', async (req, res) => res.json(await inventory(req.folder)));

  // Serialize parent checks and quota changes, including recursive deletion.
  function mutate(action) {
    return async (req, res) => {
      const temp = path.join(req.folder, '.upload');
      try {
        await fs.mkdir(temp);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        return res.status(409).json({ message: '다른 작업이 끝나면 다시 시도하세요.' });
      }
      let result;
      try {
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

  router.post('/folders', mutate(async (req, { folders }, temp) => {
    const { name, parentId = 'root' } = req.body || {};
    if (!validName(name) || ['.', '..'].includes(name.trim())) return [400, '폴더 이름을 확인해 주세요.'];
    if (!hasParent(folders, parentId)) return [404, '상위 폴더를 찾을 수 없습니다.'];
    if (folders.some(folder => folder.parentId === parentId && folder.name === name.trim()))
      return [409, '같은 이름의 폴더가 있습니다.'];
    return createEntry(req, temp, { kind: 'folder', name: name.trim(), parentId });
  }));

  router.put('/', mutate(async (req, { used, folders }, temp) => {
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
