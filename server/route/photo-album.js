const express = require('express');
const fs = require('fs-extra');
const { open } = require('node:fs/promises');
const path = require('path');
const { randomUUID } = require('crypto');
const { pipeline } = require('node:stream/promises');
const multer = require('multer');
const { isAdmin } = require('../config/env');

const maxPhotoBytes = 10 * 1024 * 1024;
const tooLarge = '사진 한 장은 10MB까지 올릴 수 있습니다.';
const missingPhoto = '사진을 찾을 수 없습니다.';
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
  let writes = Promise.resolve();

  function serialize(action) {
    const write = writes.then(action);
    writes = write.catch(() => {});
    return write;
  }

  function requireAdmin(req, res, next) {
    if (!isAdmin(req.session)) return res.status(403).json({ message: '관리자 로그인이 필요합니다.' });
    next();
  }

  router.param('photo', (req, res, next, value) => {
    if (!photoId.test(value)) return res.status(404).json({ message: missingPhoto });
    next();
  });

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

  router.get('/photos/:photo', async (req, res, next) => {
    let file;
    try {
      file = await open(path.join(directory, req.params.photo), 'r');
      // A replacement can use a different format. Inspect and stream the same open file.
      const header = Buffer.alloc(12);
      const { bytesRead } = await file.read(header, 0, header.length, 0);
      const extension = photoExtension(header.subarray(0, bytesRead));
      if (!extension) return res.status(404).json({ message: missingPhoto });
      const { size } = await file.stat();
      res.type(extension).set({
        'Cache-Control': 'no-store',
        'Content-Disposition': `inline; filename="photo.${extension}"`,
        'Content-Length': String(size),
      });
      if (req.method === 'HEAD') return res.end();
      await pipeline(file.createReadStream({ start: 0, autoClose: false }), res);
    } catch (error) {
      if (error.code === 'ENOENT') return res.status(404).json({ message: missingPhoto });
      next(error);
    } finally {
      await file?.close();
    }
  });

  async function savePhoto(req, res, next) {
    const buffer = req.file?.buffer;
    if (buffer?.length > maxPhotoBytes) return res.status(413).json({ message: tooLarge });
    const extension = buffer && photoExtension(buffer);
    if (!extension) return res.status(400).json({ message: 'JPG, PNG, WebP 사진을 선택해 주세요.' });

    const uuid = randomUUID();
    const existing = req.params.photo;
    const photo = existing || `${Date.now()}-${uuid}.${extension}`;
    const target = path.join(directory, photo);
    const temporary = path.join(directory, `.${uuid}.tmp`);
    try {
      await serialize(async () => {
        if (existing) await fs.access(target);
        else await fs.ensureDir(directory);
        try {
          await fs.writeFile(temporary, buffer, { flag: 'wx' });
          await fs.rename(temporary, target);
        } finally {
          await fs.remove(temporary);
        }
      });
      res.status(existing ? 200 : 201).json({ photo });
    } catch (error) {
      if (existing && error.code === 'ENOENT') return res.status(404).json({ message: missingPhoto });
      next(error);
    }
  }

  router.post('/', requireAdmin, parsePhoto, savePhoto);
  router.patch('/photos/:photo', requireAdmin, parsePhoto, savePhoto);
  router.delete('/photos/:photo', requireAdmin, async (req, res, next) => {
    try {
      await serialize(() => fs.unlink(path.join(directory, req.params.photo)));
      res.sendStatus(204);
    } catch (error) {
      if (error.code === 'ENOENT') return res.status(404).json({ message: missingPhoto });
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
