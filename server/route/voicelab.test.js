const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { test } = require('node:test');
const express = require('express');
const session = require('express-session');
const createVoiceLabRouter = require('./voicelab');

function wave(samples = 4800, extraChunk = false) {
  const junk = extraChunk ? Buffer.concat([Buffer.from('JUNK'), Buffer.from([4, 0, 0, 0]), Buffer.alloc(4)]) : Buffer.alloc(0);
  const header = Buffer.alloc(36);
  header.write('RIFF', 0, 'ascii');
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(48000, 24);
  header.writeUInt32LE(144000, 28);
  header.writeUInt16LE(3, 32);
  header.writeUInt16LE(24, 34);
  const data = Buffer.alloc(8 + samples * 3);
  data.write('data', 0, 'ascii');
  data.writeUInt32LE(samples * 3, 4);
  const file = Buffer.concat([header.subarray(0, 12), junk, header.subarray(12), data]);
  file.writeUInt32LE(file.length - 8, 4);
  return file;
}

async function setup(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'voicelab-'));
  const app = express();
  app.use(express.json());
  app.use(session({ secret: 'test', resave: false, saveUninitialized: false }));
  app.use('/voicelab', createVoiceLabRouter(directory, 'open-sesame'));
  const server = app.listen(0);
  t.after(() => {
    server.close();
    return fs.rm(directory, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}/voicelab`;
  let cookie = '';
  const request = async (endpoint, options = {}) => {
    const response = await fetch(base + endpoint, { ...options, headers: { cookie, ...options.headers } });
    cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie;
    return response;
  };
  const json = (method, endpoint, body) => request(endpoint, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const upload = (method, endpoint, name, content) => {
    const form = new FormData();
    form.append('file', new Blob([content], { type: 'audio/wav' }), name);
    return request(endpoint, { method, body: form });
  };
  return { directory, request, json, upload };
}

function unzip(zip) {
  const files = {};
  for (let offset = 0; zip.readUInt32LE(offset) === 0x04034b50;) {
    const size = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const name = zip.toString('utf8', offset + 30, offset + 30 + nameLength);
    const data = zip.subarray(offset + 30 + nameLength, offset + 30 + nameLength + size);
    assert.equal(zip.readUInt32LE(offset + 14), zlib.crc32(data), name);
    files[name] = data;
    offset += 30 + nameLength + size;
  }
  return files;
}

test('코드만 맞으면 입장하고 모두 같은 진행 상황을 본다', async t => {
  const { request, json } = await setup(t);
  assert.equal((await request('/state')).status, 401);
  assert.equal((await json('POST', '/session', { code: 'wrong' })).status, 403);
  assert.equal((await json('POST', '/session', { code: 'open-sesame' })).status, 204);
  const data = await (await request('/state')).json();
  assert.equal(data.sentences.length, 100);
  assert.ok(data.sentences.every(sentence => sentence.text && sentence.source));
  assert.deepEqual(data.recordings, {});
  assert.deepEqual(data.songs, []);
});

test('문장 녹음을 덮어써 저장한다', async t => {
  const { directory, request, json } = await setup(t);
  await json('POST', '/session', { code: 'open-sesame' });
  const put = body => request('/recordings/2', { method: 'PUT', headers: { 'Content-Type': 'audio/wav' }, body });
  assert.equal((await put(Buffer.from('not a wave'))).status, 400);
  assert.equal((await request('/recordings/101')).status, 404);
  assert.equal((await put(wave(10))).status, 200);
  assert.equal((await put(wave())).status, 200);
  assert.deepEqual(await fs.readFile(path.join(directory, 'sentences', '002.wav')), wave());
  assert.deepEqual(Buffer.from(await (await request('/recordings/2')).arrayBuffer()), wave());
  assert.deepEqual(Object.keys((await (await request('/state')).json()).recordings), ['2']);
});

test('노래 WAV를 올리고 이름 변경, 교체, 삭제한다', async t => {
  const { directory, request, json, upload } = await setup(t);
  await json('POST', '/session', { code: 'open-sesame' });
  assert.equal((await upload('POST', '/songs', '노래.mp3', wave())).status, 400);
  assert.equal((await upload('POST', '/songs', '가짜.wav', Buffer.from('RIFF....WAVE'))).status, 400);

  const created = await upload('POST', '/songs', '밤편지.wav', wave(48000, true));
  assert.equal(created.status, 201);
  const { song } = await created.json();
  assert.equal(song.title, '밤편지');
  assert.equal(song.seconds, 1);
  assert.equal(song.sampleRate, 48000);
  assert.equal(song.bits, 24);

  const renamed = await (await json('PATCH', `/songs/${song.id}`, { title: '  봄날  ' })).json();
  assert.equal(renamed.song.title, '봄날');
  assert.equal((await json('PATCH', `/songs/${song.id}`, { title: ' ' })).status, 400);

  const replaced = await (await upload('PUT', `/songs/${song.id}`, 'take2.wav', wave(96000))).json();
  assert.equal(replaced.song.title, '봄날');
  assert.equal(replaced.song.seconds, 2);
  assert.deepEqual(Buffer.from(await (await request(`/songs/${song.id}/audio`)).arrayBuffer()), wave(96000));
  assert.deepEqual(await fs.readdir(path.join(directory, '.incoming')), []);

  const files = unzip(Buffer.from(await (await request('/archive')).arrayBuffer()));
  assert.deepEqual(Object.keys(files), ['songs.csv', 'songs/01-봄날.wav']);
  assert.equal(files['songs.csv'].toString(), '01-봄날.wav|봄날\n');

  assert.equal((await request(`/songs/${song.id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await request(`/songs/${song.id}/audio`)).status, 404);
  assert.deepEqual((await (await request('/state')).json()).songs, []);
  assert.deepEqual(await fs.readdir(path.join(directory, 'songs')), []);
});

test('ZIP에 문장 메타데이터가 들어간다', async t => {
  const { request, json } = await setup(t);
  await json('POST', '/session', { code: 'open-sesame' });
  assert.equal((await request('/archive')).status, 404);
  await request('/recordings/3', { method: 'PUT', headers: { 'Content-Type': 'audio/wav' }, body: wave() });
  const files = unzip(Buffer.from(await (await request('/archive')).arrayBuffer()));
  assert.deepEqual(Object.keys(files), ['metadata.csv', 'wavs/003.wav']);
  assert.equal(files['metadata.csv'].toString(), '003|길은 지금 긴 산허리에 걸려 있다.\n');
  assert.deepEqual(files['wavs/003.wav'], wave());
});
