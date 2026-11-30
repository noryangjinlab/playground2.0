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

export default function AdminPage({ adminPath, membersPath, showMembers }) {
  const [access, setAccess] = useState('checking');
  const sessionExpired = useCallback(() => setAccess('login'), []);
  useEffect(() => {
    document.title = `${showMembers ? '멤버 관리' : '관리자'} | noryangjinLAB`;
  }, [showMembers]);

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
      </nav>
      {showMembers && <MemberLists onSessionExpired={sessionExpired}/>}
    </>}
  </main>;
}
