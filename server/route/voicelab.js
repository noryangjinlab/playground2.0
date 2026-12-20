const express = require('express');
const fs = require('fs-extra');
const path = require('path');
const zlib = require('zlib');
const multer = require('multer');
const { createHash, randomUUID, timingSafeEqual } = require('crypto');
const sentences = require('../config/voicelab-sentences');

const maxTakeBytes = 30 * 1024 * 1024;
const maxSongBytes = 500 * 1024 * 1024;
const songId = /^[a-f0-9-]{36}$/;
const lockedOut = '코드를 너무 많이 틀렸습니다. 1분 뒤에 다시 시도해 주세요.';
const notWave = 'WAV(PCM 또는 32bit float) 파일만 올릴 수 있습니다.';
const crcTable = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crc32 = zlib.crc32 || ((buffer, previous = 0) => {
  let crc = previous ^ 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
});

function sameCode(input, expected) {
  const digest = value => createHash('sha256').update(String(value)).digest();
  return timingSafeEqual(digest(input), digest(expected));
}

const invalid = (message, status = 400) => Object.assign(new Error(message), { status });

// RIFF 청크를 따라가며 fmt/data를 찾는다. 오디오 인터페이스 녹음은 앞에 bext, JUNK 같은 청크가 붙는 경우가 많다.
function waveInfo(header, fileSize) {
  if (header.length < 12 || header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') return null;
  let format = null;
  for (let offset = 12; offset + 8 <= header.length;) {
    const id = header.toString('ascii', offset, offset + 4);
    const size = header.readUInt32LE(offset + 4);
    if (id === 'fmt ' && offset + 24 <= header.length) {
      format = {
        code: header.readUInt16LE(offset + 8),
        channels: header.readUInt16LE(offset + 10),
        sampleRate: header.readUInt32LE(offset + 12),
        byteRate: header.readUInt32LE(offset + 16),
        bits: header.readUInt16LE(offset + 22),
      };
    }
    if (id === 'data') {
      if (!format || ![1, 3, 0xfffe].includes(format.code) || !format.byteRate) return null;
      const dataSize = Math.min(size, fileSize - offset - 8);
      const { code, byteRate, ...rest } = format;
      return { ...rest, float: code === 3, seconds: Math.round((dataSize / byteRate) * 10) / 10 };
    }
    offset += 8 + size + (size % 2);
  }
  return null;
}

async function readWaveInfo(file) {
  const [handle, { size }] = await Promise.all([fs.open(file, 'r'), fs.stat(file)]);
  try {
    const header = Buffer.alloc(Math.min(size, 256 * 1024));
    await fs.read(handle, header, 0, header.length, 0);
    return waveInfo(header, size);
  } finally {
    await fs.close(handle);
  }
}

async function fileCrc(file) {
  let crc = 0;
  for await (const chunk of fs.createReadStream(file)) crc = crc32(chunk, crc);
  return crc;
}

// 무압축(stored) ZIP 스트리밍. CRC를 먼저 계산하고 파일을 한 번 더 읽어 보낸다.
// 전체가 4GB를 넘지 않는다는 전제로 ZIP64는 쓰지 않는다.
async function writeZip(res, entries) {
  const send = async chunk => { if (!res.write(chunk)) await new Promise(resolve => res.once('drain', resolve)); };
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const size = entry.data ? entry.data.length : (await fs.stat(entry.file)).size;
    const crc = entry.data ? crc32(entry.data) : await fileCrc(entry.file);
    if (offset + size > 0xffffffff) throw new Error('ZIP 크기가 4GB를 넘습니다.');
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(size, 18);
    header.writeUInt32LE(size, 22);
    header.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x0800, 8);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(size, 20);
    record.writeUInt32LE(size, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(offset, 42);
    central.push(record, name);
    await send(Buffer.concat([header, name]));
    if (entry.data) await send(entry.data);
    else for await (const chunk of fs.createReadStream(entry.file)) await send(chunk);
    offset += header.length + name.length + size;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  res.end(Buffer.concat([directory, end]));
}

const takeName = number => `${String(number).padStart(3, '0')}.wav`;
const safeName = title => title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 80);

function songTitle(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title || title.length > 100) throw invalid('곡 제목은 1~100자로 적어 주세요.');
  return title;
}

module.exports = function createVoiceLabRouter(
  directory = process.env.VOICELAB_DATA_DIR || path.join(__dirname, '../../client/data/voicelab'),
  accessCode = process.env.VOICELAB_CODE,
) {
  const router = express.Router();
  const failures = new Map();
  const takes = path.join(directory, 'sentences');
  const songs = path.join(directory, 'songs');
  const incoming = path.join(directory, '.incoming');
  const catalog = path.join(directory, 'songs.json');
  const songPath = id => path.join(songs, `${id}.wav`);
  let writes = Promise.resolve();

  function serialize(action) {
    const write = writes.then(action);
    writes = write.catch(() => {});
    return write;
  }

  async function readSongs() {
    try {
      return await fs.readJson(catalog);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  async function saveSongs(list) {
    const temporary = `${catalog}.${randomUUID()}.tmp`;
    await fs.writeJson(temporary, list, { spaces: 2 });
    await fs.rename(temporary, catalog);
  }

  async function recordings() {
    const files = await fs.readdir(takes).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const result = {};
    for (const name of files) {
      const number = Number(/^(\d{3})\.wav$/.exec(name)?.[1]);
      if (number >= 1 && number <= sentences.length) result[number] = (await fs.stat(path.join(takes, name))).mtime.toISOString();
    }
    return result;
  }

  const upload = multer({
    storage: multer.diskStorage({
      destination: (req, file, done) => fs.ensureDir(incoming).then(() => done(null, incoming), done),
      filename: (req, file, done) => done(null, `${randomUUID()}.wav`),
    }),
    defParamCharset: 'utf8',
    limits: { fileSize: maxSongBytes, files: 1, fields: 1, fieldSize: 1024 },
    fileFilter: (req, file, done) => done(/\.wave?$/i.test(file.originalname) ? null : invalid(notWave), true),
  }).single('file');

  async function acceptSong(req) {
    if (!req.file) throw invalid('WAV 파일을 선택해 주세요.');
    const info = await readWaveInfo(req.file.path);
    if (!info) throw invalid(notWave);
    return { info, size: req.file.size, fileName: req.file.originalname };
  }

  router.post('/session', (req, res) => {
    if (!accessCode) return res.status(503).json({ message: '현태로이드 입장 코드가 설정되지 않았습니다.' });
    const failure = failures.get(req.ip);
    const recent = failure && Date.now() - failure.at < 60_000;
    if (recent && failure.count >= 5) return res.status(429).json({ message: lockedOut });
    const { code } = req.body || {};
    if (typeof code !== 'string' || !sameCode(code, accessCode)) {
      const count = recent ? failure.count + 1 : 1;
      failures.set(req.ip, { count, at: Date.now() });
      return res.status(403).json({ message: count >= 5 ? lockedOut : '입장 코드가 올바르지 않습니다.' });
    }
    failures.delete(req.ip);
    req.session.voicelab = true;
    res.status(204).end();
  });

  router.delete('/session', (req, res) => {
    if (req.session) delete req.session.voicelab;
    res.status(204).end();
  });

  router.use((req, res, next) => {
    if (req.session?.voicelab !== true) return res.status(401).json({ message: '입장 코드를 입력해 주세요.' });
    next();
  });

  router.param('number', (req, res, next, value) => {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > sentences.length) return res.status(404).json({ message: '없는 문장 번호입니다.' });
    req.takePath = path.join(takes, takeName(number));
    next();
  });

  router.param('song', (req, res, next, value) => {
    if (!songId.test(value)) return res.status(404).json({ message: '곡을 찾을 수 없습니다.' });
    next();
  });

  router.get('/state', async (req, res, next) => {
    try {
      const [taken, songList] = await Promise.all([recordings(), readSongs()]);
      res.set('Cache-Control', 'no-store').json({ sentences, recordings: taken, songs: songList });
    } catch (error) {
      next(error);
    }
  });

  router.put('/recordings/:number', express.raw({ type: 'audio/wav', limit: maxTakeBytes }), async (req, res, next) => {
    if (!Buffer.isBuffer(req.body) || !waveInfo(req.body, req.body.length)) return res.status(400).json({ message: notWave });
    try {
      await fs.ensureDir(takes);
      const temporary = `${req.takePath}.${randomUUID()}.tmp`;
      await fs.writeFile(temporary, req.body);
      await fs.rename(temporary, req.takePath);
      res.json({ recordedAt: (await fs.stat(req.takePath)).mtime.toISOString() });
    } catch (error) {
      next(error);
    }
  });

  function sendWave(res, file, downloadName) {
    res.set('Cache-Control', 'no-store');
    const options = { headers: { 'Content-Type': 'audio/wav' } };
    const missing = error => {
      if (error && !res.headersSent) res.status(404).json({ message: '파일을 찾을 수 없습니다.' });
    };
    if (downloadName) res.download(file, downloadName, options, missing);
    else res.sendFile(file, options, missing);
  }

  router.get('/recordings/:number', (req, res) => {
    sendWave(res, req.takePath, req.query.download === '1' && path.basename(req.takePath));
  });

  router.post('/songs', upload, async (req, res, next) => {
    try {
      const { info, size, fileName } = await acceptSong(req);
      const title = songTitle(req.body.title || fileName.replace(/\.wave?$/i, ''));
      const now = new Date().toISOString();
      const song = { id: randomUUID(), title, fileName, size, ...info, uploadedAt: now, updatedAt: now };
      await serialize(async () => {
        await fs.ensureDir(songs);
        await fs.move(req.file.path, songPath(song.id));
        await saveSongs([...await readSongs(), song]);
      });
      res.status(201).json({ song });
    } catch (error) {
      next(error);
    }
  });

  router.put('/songs/:song', upload, async (req, res, next) => {
    try {
      const { info, size, fileName } = await acceptSong(req);
      const song = await serialize(async () => {
        const list = await readSongs();
        const existing = list.find(item => item.id === req.params.song);
        if (!existing) throw invalid('곡을 찾을 수 없습니다.', 404);
        const updated = { ...existing, fileName, size, ...info, updatedAt: new Date().toISOString() };
        await fs.move(req.file.path, songPath(existing.id), { overwrite: true });
        await saveSongs(list.map(item => item.id === existing.id ? updated : item));
        return updated;
      });
      res.json({ song });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/songs/:song', async (req, res, next) => {
    try {
      const title = songTitle(req.body?.title);
      const song = await serialize(async () => {
        const list = await readSongs();
        const existing = list.find(item => item.id === req.params.song);
        if (!existing) throw invalid('곡을 찾을 수 없습니다.', 404);
        const updated = { ...existing, title, updatedAt: new Date().toISOString() };
        await saveSongs(list.map(item => item.id === existing.id ? updated : item));
        return updated;
      });
      res.json({ song });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/songs/:song', async (req, res, next) => {
    try {
      await serialize(async () => {
        const list = await readSongs();
        if (!list.some(item => item.id === req.params.song)) throw invalid('곡을 찾을 수 없습니다.', 404);
        await saveSongs(list.filter(item => item.id !== req.params.song));
        await fs.remove(songPath(req.params.song));
      });
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  router.get('/songs/:song/audio', async (req, res, next) => {
    try {
      const song = (await readSongs()).find(item => item.id === req.params.song);
      if (!song) return res.status(404).json({ message: '곡을 찾을 수 없습니다.' });
      sendWave(res, songPath(song.id), req.query.download === '1' && `${safeName(song.title)}.wav`);
    } catch (error) {
      next(error);
    }
  });

  router.get('/archive', async (req, res, next) => {
    try {
      const [taken, songList] = await Promise.all([recordings(), readSongs()]);
      const numbers = Object.keys(taken).map(Number).sort((a, b) => a - b);
      if (!numbers.length && !songList.length) return res.status(404).json({ message: '아직 녹음한 파일이 없습니다.' });
      const songNames = songList.map((song, index) => `songs/${String(index + 1).padStart(2, '0')}-${safeName(song.title)}.wav`);
      const csv = rows => Buffer.from(`${rows.join('\n')}\n`);
      res.set({
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="hyuntaeloid.zip"; filename*=UTF-8''${encodeURIComponent('현태로이드.zip')}`,
        'Cache-Control': 'no-store',
      });
      await writeZip(res, [
        ...numbers.length ? [{ name: 'metadata.csv', data: csv(numbers.map(number => `${takeName(number).slice(0, 3)}|${sentences[number - 1].text}`)) }] : [],
        ...numbers.map(number => ({ name: `wavs/${takeName(number)}`, file: path.join(takes, takeName(number)) })),
        ...songList.length ? [{ name: 'songs.csv', data: csv(songList.map((song, index) => `${songNames[index].slice(6)}|${song.title}`)) }] : [],
        ...songList.map((song, index) => ({ name: songNames[index], file: songPath(song.id) })),
      ]);
    } catch (error) {
      if (res.headersSent) res.destroy(error);
      else next(error);
    }
  });

  router.use(async (error, req, res, next) => {
    if (req.file) await fs.remove(req.file.path).catch(() => {});
    if (res.headersSent) return next(error);
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : error instanceof multer.MulterError ? 400 : error.status || error.statusCode || 500;
    if (status >= 500) console.error('현태로이드 요청 실패:', req.method, req.originalUrl, error);
    res.status(status).json({
      message: error.code === 'LIMIT_FILE_SIZE' ? '파일이 너무 큽니다. 노래는 한 파일에 500MB까지 올릴 수 있습니다.'
        : status === 413 ? '녹음이 너무 깁니다. 문장 하나는 30MB까지 저장할 수 있습니다.' : status >= 500 ? '현태로이드 저장 중 오류가 발생했습니다.' : error.message,
    });
  });

  return router;
};
