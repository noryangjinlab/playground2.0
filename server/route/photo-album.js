const express = require('express');
const fs = require('fs-extra');
const path = require('path');
const { randomUUID } = require('crypto');
const multer = require('multer');
const { isAdmin } = require('../config/env');

const maxPhotoBytes = 10 * 1024 * 1024;
const tooLarge = '사진 한 장은 10MB까지 올릴 수 있습니다.';
const photoId = /^\d{13}-[a-f0-9-]{36}\.(?:jpg|png|webp)$/;
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function photoExtension(buffer) {
  if (buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.subarray(0, 8).equals(pngSignature)) return 'png';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

module.exports = function createPhotoAlbumRouter(directory = process.env.PHOTO_ALBUM_DATA_DIR || path.join(__dirname, '../data/photo-album')) {
  const router = express.Router();
  const parsePhoto = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxPhotoBytes + 1, files: 1, fields: 0 },
  }).single('photo');

  router.get('/', async (req, res, next) => {
    try {
      const files = await fs.readdir(directory, { withFileTypes: true }).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      const photos = files.filter(file => file.isFile() && photoId.test(file.name))
        .map(file => file.name).sort().reverse();
      res.set('Cache-Control', 'no-store').json({ photos });
    } catch (error) {
      next(error);
    }
  });

  router.get('/photos/:photo', (req, res) => {
    if (!photoId.test(req.params.photo)) return res.sendStatus(404);
    res.sendFile(req.params.photo, { root: directory, immutable: true, maxAge: '1y' });
  });

  router.post('/', (req, res, next) => {
    if (!isAdmin(req.session)) return res.status(403).json({ message: '관리자 로그인이 필요합니다.' });
    next();
  }, parsePhoto, async (req, res, next) => {
    const buffer = req.file?.buffer;
    if (buffer?.length > maxPhotoBytes) return res.status(413).json({ message: tooLarge });
    const extension = buffer && photoExtension(buffer);
    if (!extension) return res.status(400).json({ message: 'JPG, PNG, WebP 사진을 선택해 주세요.' });

    const uuid = randomUUID();
    const photo = `${Date.now()}-${uuid}.${extension}`;
    const temporary = path.join(directory, `.${uuid}.tmp`);
    try {
      await fs.ensureDir(directory);
      try {
        await fs.writeFile(temporary, buffer, { flag: 'wx' });
        await fs.rename(temporary, path.join(directory, photo));
      } finally {
        await fs.remove(temporary);
      }
      res.status(201).json({ photo });
    } catch (error) {
      next(error);
    }
  });

  router.use((error, req, res, next) => {
    if (!(error instanceof multer.MulterError)) return next(error);
    if (error.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ message: tooLarge });
    res.status(400).json({ message: '사진 한 장을 선택해 주세요.' });
  });

  return router;
};
