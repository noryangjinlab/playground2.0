const express = require('express');
const fs = require('fs-extra');
const path = require('path');
const { randomUUID } = require('crypto');
const { isAdmin } = require('../config/env');

module.exports = function createRouter(directory = process.env.BOHEMIAN_DRIFT_DATA_DIR || path.join(__dirname, '../data/bohemian-drift'),
  photos = path.join(__dirname, '../data/explorer/idiocritic')) {
  const router = express.Router();
  const upload = require('multer')({ limits: { files: 1, fileSize: 10 * 1024 ** 2, fields: 8 } }).single('photo');
  const photoName = /^[a-f0-9-]{36}\.(jpg|png|webp|gif)$/;
  router.get('/photos/:name', (req, res) => {
    if (!photoName.test(req.params.name)) return res.sendStatus(404);
    res.sendFile(req.params.name, { root: photos });
  });

  function parseReview(req, res, next) {
    if (!isAdmin(req.session)) return res.sendStatus(403);
    upload(req, res, error => {
      if (error) return res.status(400).json({ message: '10 MB 이하의 사진 한 장을 선택하세요.' });
      if (req.is('multipart/form-data')) req.body.rating = Number(req.body.rating);
      next();
    });
  }
  const catalog = path.join(directory, 'reviews.json');
  let writes = Promise.resolve();

  async function read() {
    try {
      return await fs.readJson(catalog);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  function save(id, fields, photo, remove) {
    const write = writes.then(async () => {
      const reviews = await read();
      const existing = reviews.find(review => review.id === id);
      if (id && !existing) return null;
      const review = { id: id || randomUUID(), createdAt: existing?.createdAt || new Date().toISOString(), ...fields };
      if (photo) review.photo = randomUUID() + '.' + photo.ext;
      else if (!remove && existing?.photo) review.photo = existing.photo;
      const updated = existing ? reviews.map(item => item.id === id ? review : item) : [review, ...reviews];
      const temporary = path.join(directory, `${randomUUID()}.tmp`);
      await fs.ensureDir(directory);
      try {
        if (photo) await fs.outputFile(path.join(photos, review.photo), photo.buffer);
        await fs.writeJson(temporary, updated, { spaces: 2 });
        await fs.rename(temporary, catalog);
      } catch (error) {
        if (photo) await fs.remove(path.join(photos, review.photo));
        throw error;
      } finally {
        await fs.remove(temporary);
      }
      if (photoName.test(existing?.photo) && existing.photo !== review.photo)
        await fs.remove(path.join(photos, existing.photo)).catch(console.error);
      return review;
    });
    writes = write.catch(() => {});
    return write;
  }

  router.get('/', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store').json({ reviews: await read(), canEdit: isAdmin(req.session) });
    } catch (error) {
      next(error);
    }
  });

  async function writeReview(req, res, next) {
    let photo;
    if (req.file) {
      const { buffer } = req.file;
      const head = buffer.subarray(0, 12).toString('hex');
      const ext = head.startsWith('ffd8ff') ? 'jpg' : head.startsWith('89504e470d0a1a0a') ? 'png'
        : /^47494638(37|39)61/.test(head) ? 'gif' : /^52494646........57454250/.test(head) ? 'webp' : null;
      if (!ext) return res.status(400).json({ message: 'JPG, PNG, GIF, WebP 사진만 가능합니다.' });
      photo = { buffer, ext };
    }
    const { title, category, creator = '', rating, note = '' } = req.body || {};
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 160 ||
      !['album', 'comic', 'anime', 'novel', 'film', 'music', 'game', 'other'].includes(category) ||
      typeof creator !== 'string' || creator.trim().length > 120 ||
      typeof rating !== 'number' || !Number.isInteger(rating * 2) || rating < 0.5 || rating > 10 ||
      typeof note !== 'string' || note.trim().length > 4000) {
      return res.status(400).json({ message: '제목, 분야, 평점과 글자 수를 확인해 주세요.' });
    }
    try {
      const review = await save(req.params.id, { title: title.trim(), category, creator: creator.trim(), rating, note: note.trim() }, photo, req.body.remove === 'true');
      if (!review) return res.status(404).json({ message: '리뷰를 찾을 수 없습니다.' });
      res.status(req.params.id ? 200 : 201).json({ review });
    } catch (error) {
      next(error);
    }
  }

  router.post('/', parseReview, writeReview);
  router.patch('/:id', parseReview, writeReview);
  return router;
};
