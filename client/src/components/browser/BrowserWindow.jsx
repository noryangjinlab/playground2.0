import { useEffect, useRef, useState } from 'react';
import { AppWindow } from '../app-window';
import { cbtExams } from '../../cbtExams.js';
import '../../style/browser.css';
import HelpPage from './HelpPage';
import HomePage from './HomePage';
import PassbankPage from './PassbankPage';
import IdiocriticPage from './IdiocriticPage';
import { PhotoAlbumPage } from './PhotoAlbum';

const pages = [
  { id: 'home', title: '홈', component: HomePage },
  { id: 'help', title: '파일탐색기 도움말', component: HelpPage },
  { id: 'passbank', title: 'cbt 문제은행', component: PassbankPage },
  { id: 'idiocritic', title: 'Idiocritic', component: IdiocriticPage },
  { id: 'photo-album', title: '사진첩', component: PhotoAlbumPage },
];
const allPages = [...pages, ...cbtExams.map(exam => ({ id: exam.page, component: PassbankPage, exam }))];

export default function BrowserWindow({ pageId = 'home', onPageChange, ...windowProps }) {
  const initialPage = allPages.some(page => page.id === pageId) ? pageId : 'home';
  const [currentId, setCurrentId] = useState(initialPage);
  const [maximized, setMaximized] = useState(true);
  const currentRef = useRef(initialPage);
  const [history, setHistory] = useState({ items: [initialPage], index: 0 });
  const currentPage = allPages.find(page => page.id === currentId) || pages[0];
  const Page = currentPage.component;

  const navigateTo = id => {
    if (currentRef.current === id || !allPages.some(page => page.id === id)) return;
    currentRef.current = id;
    setCurrentId(id);
    setHistory(previous => {
      const items = [...previous.items.slice(0, previous.index + 1), id];
      return { items, index: items.length - 1 };
    });
    onPageChange?.(id);
  };

  useEffect(() => {
    if (!allPages.some(page => page.id === pageId) || currentRef.current === pageId) return;
    currentRef.current = pageId;
    setCurrentId(pageId);
    setHistory(previous => {
      const items = [...previous.items.slice(0, previous.index + 1), pageId];
      return { items, index: items.length - 1 };
    });
  }, [pageId]);

  const goToHistory = index => {
    const id = history.items[index];
    if (!id) return;
    currentRef.current = id;
    setCurrentId(id);
    setHistory(previous => ({ ...previous, index }));
    onPageChange?.(id);
  };

  return <AppWindow {...windowProps} title="@ explorer" icon="/images/icon/i_explorer.png" width={900} height={650} className="browser-window"
    maximized={maximized} onMaximizedChange={setMaximized}>
    <div className="browser-frame">
      <div className="browser-toolbar" aria-label="브라우저 탐색 도구">
        <button type="button" aria-label="뒤로" title="뒤로" disabled={history.index === 0} onClick={() => goToHistory(history.index - 1)}>
          <span aria-hidden="true">←</span>
        </button>
        <button type="button" aria-label="앞으로" title="앞으로" disabled={history.index >= history.items.length - 1} onClick={() => goToHistory(history.index + 1)}>
          <span aria-hidden="true">→</span>
        </button>
        <button type="button" aria-label="홈" title="Explorer 홈" onClick={() => navigateTo('home')}>
          <span className="browser-home-icon" aria-hidden="true"/>
        </button>
      </div>
      <div className={`browser-layout ${currentId !== 'help' ? 'browser-layout-home' : ''}`}>
        <nav className="browser-pages" aria-label="페이지 링크">
          <strong>페이지</strong>
          {pages.map(page => <button key={page.id} type="button" className={currentId === page.id ? 'is-current' : ''}
            aria-current={currentId === page.id ? 'page' : undefined} onClick={() => navigateTo(page.id)}>{page.title}</button>)}
        </nav>
        <main className="browser-page" key={currentId}>
          <Page exam={currentPage.exam} onNavigate={navigateTo}/>
        </main>
      </div>
    </div>
  </AppWindow>;
}
