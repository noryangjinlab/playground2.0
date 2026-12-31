import { useEffect, useRef, useState } from 'react';
import { apiUrl, fetchApi } from '../api';
import { AppWindow } from './app-window';
import DocumentMenuBar from './document/DocumentMenuBar';
import '../style/document.css';
import '../style/cloud.css';

const folderIcon = '/images/icon/directory_open_1.png';
const root = { id: 'root', name: '파일탐색기' };

function bytes(value) {
  const unit = Math.min(3, Math.floor(Math.log(Math.max(1, value)) / Math.log(1024)));
  return Number((value / 1024 ** unit).toFixed(2)) + ' ' + ['B', 'KB', 'MB', 'GB'][unit];
}

export default function CloudWindow({ onLogin, ...props }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [needsLogin, setNeedsLogin] = useState(false);
  const [busy, setBusy] = useState('');
  const [maximized, setMaximized] = useState(false);
  const [treeVisible, setTreeVisible] = useState(true);
  const [selected, setSelected] = useState(root.id);
  const [expanded, setExpanded] = useState(new Set([root.id]));
  const picker = useRef(null);
  const current = useRef(null);

  async function refresh(action) {
    current.current?.abort();
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setError('');
    setNeedsLogin(false);
    setBusy('불러오는 중…');
    try {
      if (action) {
        try { await action(signal); }
        catch (e) { if (!signal.aborted) setError(e.message); }
      }
      const result = await fetchApi('/cloud', { signal });
      if (!signal.aborted) setData(result);
    } catch (e) {
      if (!signal.aborted) {
        setData(null);
        setNeedsLogin(e.status === 401);
        setError(e.message);
      }
    } finally {
      if (!signal.aborted) setBusy('');
    }
  }

  useEffect(() => {
    const reset = () => {
      setData(null);
      setSelected(root.id);
      setExpanded(new Set([root.id]));
      refresh();
    };
    reset();
    window.addEventListener('auth-changed', reset);
    return () => {
      current.current?.abort();
      window.removeEventListener('auth-changed', reset);
    };
  }, []);

  function upload(event) {
    const files = Array.from(event.target.files);
    event.target.value = '';
    if (!files.length) return;
    refresh(async signal => {
      for (const file of files) {
        signal.throwIfAborted();
        setBusy(file.name + ' 업로드 중…');
        await fetchApi('/cloud?' + new URLSearchParams({ name: file.name, parentId: folder.id }), {
          method: 'PUT', body: file, headers: { 'Content-Type': 'application/octet-stream' }, signal,
        });
      }
    });
  }

  const folders = new Map([[root.id, root]]);
  const children = new Map();
  for (const item of data?.folders ?? []) {
    folders.set(item.id, item);
    if (!children.has(item.parentId)) children.set(item.parentId, []);
    children.get(item.parentId).push(item);
  }
  const folder = folders.get(selected) || root;
  const subfolders = children.get(folder.id) || [];
  const files = data?.files.filter(file => (file.parentId || root.id) === folder.id) || [];
  const path = [];
  for (let item = folder; item; item = folders.get(item.parentId)) path.unshift(item.name);
  const address = path.join(' \\ ');
  const disabled = !data || !!busy;

  function openFolder(id) {
    setSelected(id);
    setExpanded(previous => new Set(previous).add(id));
    setError('');
  }

  function toggle(id) {
    setExpanded(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function newFolder() {
    const name = window.prompt('새 폴더 이름')?.trim();
    if (!name) return;
    refresh(async signal => {
      await fetchApi('/cloud/folders', {
        method: 'POST', body: JSON.stringify({ name, parentId: folder.id }), signal,
      });
      if (!signal.aborted) setExpanded(previous => new Set(previous).add(folder.id));
    });
  }

  function remove(item) {
    if (!window.confirm('“' + item.name + '”을(를) 삭제할까요?')) return;
    refresh(async signal => {
      await fetchApi('/cloud/' + item.id, { method: 'DELETE', signal });
      if (!signal.aborted && item.id === selected) openFolder(item.parentId);
    });
  }

  function branch(item, depth = 0) {
    const items = children.get(item.id);
    const active = item.id === folder.id;
    const opened = expanded.has(item.id);
    return <div className="explorer-branch" key={item.id}>
      <div className="explorer-tree-row" style={{ paddingLeft: depth * 16 + 4 }}>
        {items ? <button className="explorer-expander" aria-label={item.name + (opened ? ' 접기' : ' 펼치기')}
          aria-expanded={opened} onClick={() => toggle(item.id)}>{opened ? '−' : '+'}</button> : <span className="explorer-tree-spacer"/>}
        <button className={'explorer-node' + (active ? ' selected' : '')} aria-current={active ? 'page' : undefined}
          disabled={disabled} onClick={() => openFolder(item.id)} title={item.name}>
          <img src={folderIcon} alt=""/><span>{item.name}</span>
        </button>
      </div>
      {opened && items?.map(child => branch(child, depth + 1))}
    </div>;
  }

  const chooseFiles = () => picker.current.click();
  const reload = () => refresh();
  return <AppWindow {...props} title="파일탐색기" icon={folderIcon} className="document-window cloud-window" width={860} height={570}
    maximized={maximized} onMaximizedChange={setMaximized} closable={!busy}
    footer={<div className="explorer-status" role="status">
      <span>{busy || (data ? subfolders.length + '개 폴더, ' + files.length + '개 파일' : '')}</span>
      {data && <progress aria-label="사용한 저장 공간" value={data.used} max={data.limit}/>}
    </div>}>
    <DocumentMenuBar fileItems={[
      { label: '새 폴더…', icon: '+', disabled, action: newFolder },
      { label: '파일 업로드…', icon: '↑', disabled, action: chooseFiles },
      { label: '현재 폴더 삭제', icon: '×', disabled: disabled || folder === root, action: () => remove(folder) },
      { label: '새로 고침', icon: '↻', separator: true, disabled: !!busy, action: reload },
    ]} maximized={maximized} onMaximize={() => setMaximized(true)} onRestore={() => setMaximized(false)}
      onMinimize={props.onMinimize} onClose={busy ? undefined : props.onClose}/>
    <input hidden type="file" multiple ref={picker} onChange={upload}/>
    <div className="explorer-toolbar">
      <div className="explorer-address" title={address}><img src={folderIcon} alt=""/><span>{address}</span></div>
      <button aria-pressed={treeVisible} aria-controls="cloud-tree" aria-expanded={treeVisible} onClick={() => setTreeVisible(value => !value)}>폴더</button>
      <button title="상위 폴더" aria-label="상위 폴더" disabled={disabled || folder === root} onClick={() => openFolder(folder.parentId)}>↑</button>
      <button title="새로 고침" aria-label="새로 고침" disabled={!!busy} onClick={reload}>↻</button>
      <button disabled={disabled} onClick={newFolder}>새 폴더</button>
      <button disabled={disabled} onClick={chooseFiles}>파일 업로드</button>
    </div>
    <div className={'explorer-panes' + (treeVisible ? '' : ' tree-hidden')}>
      <aside id="cloud-tree" className="explorer-tree" aria-label="폴더 탐색" hidden={!treeVisible}>
        <div className="explorer-pane-heading">폴더</div>
        <div className="explorer-tree-scroll">{branch(root)}</div>
      </aside>
      <section className="explorer-editor-pane" aria-label="파일 목록">
        <div className="explorer-pane-heading cloud-heading">{folder.name}</div>
        <div className="cloud-list">
          {error && <p role="alert">{error}</p>}
          {needsLogin && !busy && <button className="win98-button" onClick={onLogin}>로그인 / 회원가입</button>}
          {subfolders.map(item => <div className="cloud-row" key={item.id}>
            <button className="cloud-name" disabled={disabled} onClick={() => openFolder(item.id)}><img src={folderIcon} alt=""/>{item.name}</button>
            <button className="win98-button" aria-label={item.name + ' 폴더 삭제'} disabled={disabled} onClick={() => remove(item)}>삭제</button>
          </div>)}
          {files.map(file => <div className="cloud-row" key={file.id}>
            <a className="cloud-name" href={apiUrl('/cloud/' + file.id)} title="다운로드" download={file.name}>
              <img src="/images/icon/file_lines.png" alt=""/>{file.name}
            </a>
            <span>{bytes(file.size)}</span>
            <button className="win98-button" aria-label={file.name + ' 파일 삭제'} disabled={disabled} onClick={() => remove(file)}>삭제</button>
          </div>)}
          {data && !subfolders.length && !files.length && !error && <p>빈 폴더입니다.</p>}
        </div>
      </section>
    </div>
  </AppWindow>;
}
