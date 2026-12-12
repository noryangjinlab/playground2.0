import { test } from 'node:test';
import assert from 'node:assert/strict';
import { desktopLink, readDesktopLink } from './desktopLink.js';

test('links restore one app and its page', () => {
  for (const [app, page] of [['explorer', 'help'], ['explorer', 'passbank'], ['explorer', 'idiocritic'], ['documents', '문서 / ? & #'], ['auth', 'signup'], ['jukebox', null], ['welcome', null]]) {
    const { search, pathname } = new URL(desktopLink(app, page), 'https://noryangjinlab.org');
    assert.deepEqual(readDesktopLink(search, pathname), { app, page });
  }
});

test('unknown apps and pages fall back safely', () => {
  assert.deepEqual(readDesktopLink('?app=unknown&page=help'), { app: null, page: null });
  assert.deepEqual(readDesktopLink('?app=explorer&page=unknown'), { app: 'explorer', page: 'home' });
  assert.deepEqual(readDesktopLink('?app=documents'), { app: 'documents', page: 'root' });
  assert.equal(desktopLink(undefined), '/');
});

test('CBT links distinguish the exam list and the selected qualification', () => {
  for (const slug of ['computer-level-1', 'electrical-engineer', 'information-security-engineer', 'information-communications-engineer']) {
    const page = `passbank/${slug}`;
    const url = desktopLink('explorer', page);
    assert.equal(url, `/cbt/${slug}/`);
    assert.deepEqual(readDesktopLink('', url), { app: 'explorer', page });
    assert.deepEqual(readDesktopLink(`?app=explorer&page=${encodeURIComponent(page)}`), { app: 'explorer', page });
  }
  assert.deepEqual(readDesktopLink('?app=explorer&page=passbank'), { app: 'explorer', page: 'passbank' });
});

test('the photo album detail opens from its Explorer link', () => {
  const url = desktopLink('explorer', 'photo-album');
  assert.deepEqual(readDesktopLink(url.slice(1)), { app: 'explorer', page: 'photo-album' });
});

test('sharing the active app discards other apps and private form or playback state', () => {
  const opened = readDesktopLink('?app=explorer&page=help&apps=documents,jukebox&password=secret&playing=true');
  assert.equal(desktopLink(opened.app, opened.page), '/?app=explorer&page=help');
});
