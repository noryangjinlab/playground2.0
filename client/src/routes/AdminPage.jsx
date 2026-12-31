import { useCallback, useEffect, useState } from 'react';
import AuthWindow from '../components/AuthWindow';
import { fetchApi } from '../api';
import '../style/member-admin.css';

const requestTimeFormat = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function MemberTable({ title, rows, onApprove, disabled, approving }) {
  return <section className="member-admin-list">
    <h2>{title} <span>{rows.length}명</span></h2>
    {rows.length ? <div className="member-admin-scroll" tabIndex={0} aria-label={title}>
      <table aria-label={title}>
        <thead><tr><th scope="col">아이디</th><th scope="col">이름</th><th scope="col">닉네임</th><th scope="col">이메일</th>{onApprove && <><th scope="col">신청 시각 (KST)</th><th scope="col">승인</th></>}</tr></thead>
        <tbody>{rows.map(member => <tr key={member.username}>
          <th scope="row">{member.username}</th><td>{member.name}</td><td>{member.nickname}</td><td>{member.email}</td>
          {onApprove && <>
            <td>{member.requestedAt ? <time dateTime={member.requestedAt}>{requestTimeFormat.format(new Date(member.requestedAt))}</time> : '기록 없음'}</td>
            <td><button type="button" disabled={disabled} aria-label={`${member.username} 가입 승인`} onClick={() => onApprove(member)}>{approving === member.username ? '처리 중…' : '승인'}</button></td>
          </>}
        </tr>)}</tbody>
      </table>
    </div> : <p>{onApprove ? '대기 중인 가입 신청이 없습니다.' : '등록된 회원이 없습니다.'}</p>}
  </section>;
}

function MemberLists({ onSessionExpired }) {
  const [lists, setLists] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [approving, setApproving] = useState('');
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal, cache: 'no-store' };
    Promise.all([fetchApi('/auth/standby', options), fetchApi('/auth/allusers', options)])
      .then(([pending, approved]) => {
        if (!controller.signal.aborted) setLists({ pending: pending.list, approved: approved.users });
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        if (error.status === 401 || error.status === 403) onSessionExpired();
        else setLoadError(error.message);
      });
    return () => controller.abort();
  }, [refresh, onSessionExpired]);

  function reload() {
    setLists(null);
    setLoadError('');
    setRefresh(value => value + 1);
  }

  async function approve(member) {
    if (approving || !window.confirm(`“${member.username}” 계정의 가입을 승인할까요?`)) return;
    setApproving(member.username);
    setNotice(null);
    try {
      const result = await fetchApi('/auth/confirmstandby', { method: 'POST', body: JSON.stringify({ username: member.username }) });
      setNotice({ text: result.message });
      reload();
    } catch (error) {
      if (error.status === 401 || error.status === 403) onSessionExpired();
      else {
        setNotice({ text: error.message, error: true });
        if (error.status === 404) reload();
      }
    } finally {
      setApproving('');
    }
  }

  return <>
    <div className="member-admin-actions"><button type="button" disabled={Boolean(approving) || (!lists && !loadError)} onClick={reload}>새로고침</button></div>
    {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
    {loadError ? <p role="alert">{loadError}</p> : !lists ? <p role="status">회원 정보를 불러오는 중…</p> : <>
      <MemberTable title="가입 승인 대기" rows={lists.pending} onApprove={approve} disabled={Boolean(approving)} approving={approving}/>
      <MemberTable title="회원 목록" rows={lists.approved}/>
    </>}
  </>;
}

function CloudFolders({ onSessionExpired }) {
  const [data, setData] = useState(null);
  const [refresh, setRefresh] = useState(0);
  const [creating, setCreating] = useState('');
  const [notice, setNotice] = useState(null);
  const [query, setQuery] = useState('');
  const [pendingOnly, setPendingOnly] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetchApi('/cloud/admin/folders', { signal: controller.signal, cache: 'no-store' })
      .then(result => { if (!controller.signal.aborted) setData(result); })
      .catch(error => {
        if (controller.signal.aborted) return;
        if (error.status === 401 || error.status === 403) onSessionExpired();
        else setNotice({ error: true, text: error.message });
      });
    return () => controller.abort();
  }, [refresh, onSessionExpired]);

  function reload() {
    setNotice(null);
    setData(null);
    setRefresh(value => value + 1);
  }

  async function createFolder(username) {
    if (creating || !window.confirm('“' + username + '” 회원의 개인 폴더를 생성할까요?')) return;
    setCreating(username);
    setNotice(null);
    try {
      const result = await fetchApi('/cloud/admin/folders', { method: 'POST', body: JSON.stringify({ username }) });
      setData(previous => ({
        ...previous,
        members: previous.members.map(member => member.username === username ? { ...member, ready: true } : member),
      }));
      setNotice({ text: result.message });
    } catch (error) {
      if (error.status === 401 || error.status === 403) onSessionExpired();
      else setNotice({ error: true, text: error.message });
    } finally {
      setCreating('');
    }
  }

  const term = query.trim().toLowerCase();
  const members = data?.members.filter(member => (!pendingOnly || !member.ready) &&
    [member.username, member.name, member.nickname].some(value => value?.toLowerCase().includes(term)));
  const pending = data?.members.filter(member => !member.ready).length;

  return <section className="member-admin-list">
    <h2>파일탐색기 관리 {data && <span>전체 {data.members.length}명 · 미생성 {pending}명</span>}</h2>
    <div className="cloud-admin-actions">
      <input type="search" aria-label="회원 검색" placeholder="아이디, 이름, 닉네임 검색" value={query} onChange={event => setQuery(event.target.value)}/>
      <label><input type="checkbox" checked={pendingOnly} onChange={event => setPendingOnly(event.target.checked)}/> 미생성 회원만 보기</label>
      <button type="button" disabled={Boolean(creating) || (!data && !notice)} onClick={reload}>새로고침</button>
    </div>
    {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
    {!data && !notice && <p role="status">회원과 폴더 정보를 불러오는 중…</p>}
    {data && (members.length ? <div className="member-admin-scroll" tabIndex={0} aria-label="회원별 개인 폴더">
      <table aria-label="회원별 개인 폴더">
        <thead><tr><th scope="col">아이디</th><th scope="col">이름</th><th scope="col">닉네임</th><th scope="col">폴더 상태</th><th scope="col">관리</th></tr></thead>
        <tbody>{members.map(member => <tr key={member.username}>
          <th scope="row">{member.username}</th><td>{member.name}</td><td>{member.nickname}</td>
          <td className="cloud-admin-state">{member.ready ? '사용 가능' : '미생성'}</td>
          <td>{member.ready ? '—' : <button type="button" aria-label={member.username + ' 폴더 생성'}
            disabled={Boolean(creating)} onClick={() => createFolder(member.username)}>
            {creating === member.username ? '생성 중…' : '폴더 생성'}
          </button>}</td>
        </tr>)}</tbody>
      </table>
    </div> : <p>{!data.members.length ? '등록된 회원이 없습니다.' : pendingOnly && !pending ? '모든 회원의 폴더가 생성되었습니다.' : '검색 조건에 맞는 회원이 없습니다.'}</p>)}
  </section>;
}

export default function AdminPage({ adminPath, membersPath, cloudPath, path }) {
  const showMembers = path === membersPath;
  const showCloud = path === cloudPath;
  const [access, setAccess] = useState('checking');
  const sessionExpired = useCallback(() => setAccess('login'), []);
  useEffect(() => {
    document.title = `${showMembers ? '멤버 관리' : showCloud ? '파일탐색기 관리' : '관리자'} | noryangjinLAB`;
  }, [showMembers, showCloud]);

  useEffect(() => {
    let controller;
    function checkAccess() {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      fetchApi('/auth/me', { signal: request.signal, cache: 'no-store' })
        .then(user => { if (!request.signal.aborted) setAccess(user.isAdmin === true ? 'admin' : 'denied'); })
        .catch(error => {
          if (!request.signal.aborted) setAccess(error.status === 401 ? 'login' : 'error');
        });
    }
    checkAccess();
    window.addEventListener('auth-changed', checkAccess);
    return () => {
      controller.abort();
      window.removeEventListener('auth-changed', checkAccess);
    };
  }, []);

  return <main className="member-admin">
    <header><h1><a href={adminPath}>관리자</a></h1><a href="/">바탕화면</a></header>
    {access === 'checking' && <p role="status">관리자 권한을 확인하는 중…</p>}
    {access === 'login' && <AuthWindow loginOnly minimizable={false} maximizable={false}/>}
    {access === 'denied' && <p role="alert">관리자 계정으로 로그인해야 합니다. <a href="/?app=auth">계정 전환</a></p>}
    {access === 'error' && <p role="alert">로그인 상태를 확인하지 못했습니다. <button type="button" onClick={() => window.location.reload()}>다시 시도</button></p>}
    {access === 'admin' && <>
      <nav className="member-admin-nav" aria-label="관리자 메뉴">
        <a href={membersPath} aria-current={showMembers ? 'page' : undefined}>멤버 관리</a>
        <a href={cloudPath} aria-current={showCloud ? 'page' : undefined}>파일탐색기 관리</a>
      </nav>
      {showCloud && <CloudFolders onSessionExpired={sessionExpired}/>}
      {showMembers && <MemberLists onSessionExpired={sessionExpired}/>}
    </>}
  </main>;
}
