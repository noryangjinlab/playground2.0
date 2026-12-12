const express = require('express');
const fs = require('fs-extra');
const path = require('path');
const { randomUUID } = require('crypto');
const { isAdmin } = require('../config/env');

module.exports = function createRouter(directory = process.env.BOHEMIAN_DRIFT_DATA_DIR || path.join(__dirname, '../data/bohemian-drift')) {
  const router = express.Router();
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

  function save(id, fields) {
    const write = writes.then(async () => {
      const reviews = await read();
      const existing = reviews.find(review => review.id === id);
      if (id && !existing) return null;
      const review = { id: id || randomUUID(), createdAt: existing?.createdAt || new Date().toISOString(), ...fields };
      const updated = existing ? reviews.map(item => item.id === id ? review : item) : [review, ...reviews];
      const temporary = path.join(directory, `${randomUUID()}.tmp`);
      await fs.ensureDir(directory);
      try {
        await fs.writeJson(temporary, updated, { spaces: 2 });
        await fs.rename(temporary, catalog);
      } finally {
        await fs.remove(temporary);
      }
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
    if (!isAdmin(req.session)) return res.status(403).json({ message: '관리자 로그인이 필요합니다.' });
    const { title, category, creator = '', rating, note = '' } = req.body || {};
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 160 ||
      !['album', 'comic', 'anime', 'novel', 'film', 'music', 'game', 'other'].includes(category) ||
      typeof creator !== 'string' || creator.trim().length > 120 ||
      !Number.isInteger(rating) || rating < 1 || rating > 10 ||
      typeof note !== 'string' || note.trim().length > 4000) {
      return res.status(400).json({ message: '제목, 분야, 평점과 글자 수를 확인해 주세요.' });
    }
    try {
      const review = await save(req.params.id, { title: title.trim(), category, creator: creator.trim(), rating, note: note.trim() });
      if (!review) return res.status(404).json({ message: '리뷰를 찾을 수 없습니다.' });
      res.status(req.params.id ? 200 : 201).json({ review });
    } catch (error) {
      next(error);
    }
  }

  router.post('/', writeReview);
  router.patch('/:id', writeReview);
  return router;
};
