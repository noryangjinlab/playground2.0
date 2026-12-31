import Home from './routes/home';
import { lazy, Suspense } from 'react';

const AdminPage = lazy(() => import('./routes/AdminPage'));
const adminPath = '/admin/bugcity';
const membersPath = `${adminPath}/members`;
const cloudPath = adminPath + '/cloud';
const VoiceLabPage = lazy(() => import('./routes/VoiceLabPage'));

export default function App() {
  const path = window.location.pathname.replace(/\/$/, '');
  if (path === '/hyuntaeloid') {
    return <Suspense fallback={<p role="status">현태로이드를 불러오는 중…</p>}><VoiceLabPage/></Suspense>;
  }
  if ([adminPath, membersPath, cloudPath].includes(path)) {
    return <Suspense fallback={<p role="status">관리자 화면을 불러오는 중…</p>}>
      <AdminPage adminPath={adminPath} membersPath={membersPath} cloudPath={cloudPath} path={path}/>
    </Suspense>;
  }
  return <Home/>;
}
