import { explorerSharePages } from './sharePages.js';

const appIds = ['cloud', 'explorer', 'documents', 'jukebox', 'welcome', 'auth'];

export function readDesktopLink(search, pathname = '/') {
  const normalizedPath = `${pathname.replace(/\/$/, '')}/`;
  const sharedPage = explorerSharePages.find(item => item.path === normalizedPath);
  if (sharedPage) return { app: 'explorer', page: sharedPage.page };
  const params = new URLSearchParams(search);
  const app = params.get('app');
  if (!appIds.includes(app)) return { app: null, page: null };
  let page = params.get('page');
  if (app === 'explorer') {
    if (page === 'bohemian-drift') page = 'idiocritic';
    if (!['home', 'help', 'photo-album'].includes(page) && !explorerSharePages.some(item => item.page === page)) page = 'home';
  }
  else if (app === 'auth') page = page === 'signup' ? 'signup' : 'login';
  else if (app === 'documents') page = page || 'root';
  else page = null;
  return { app, page };
}

export function desktopLink(app, page) {
  if (!appIds.includes(app)) return '/';
  if (app === 'explorer') {
    const sharedPage = explorerSharePages.find(item => item.page === page);
    if (sharedPage) return sharedPage.path;
  }
  const params = new URLSearchParams({ app });
  if (page && ['explorer', 'documents', 'auth'].includes(app)) params.set('page', page);
  return `/?${params}`;
}
