import { useEffect, useRef, useState } from 'react';
import { apiUrl, fetchApi } from '../api';
import { AppWindow } from './app-window';
import DocumentMenuBar from './document/DocumentMenuBar';
import CloudMenu from './CloudMenu';
import { droppedEntries, fileType, mb, sortedEntries, sortKeys, uploadEntries, views } from './cloudFiles';
import '../style/document.css';
import '../style/cloud.css';

const folderIcon = '/images/icon/directory_open_1.png';
const dateFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'short', timeStyle: 'short', hour12: false });
const dragType = 'application/x-cloud-entry';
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
  const [view, setView] = useState('details');
  const [sort, setSort] = useState({ key: 'name', descending: false });
  const [menu, setMenu] = useState(null);
  const [highlight, setHighlight] = useState(null);
  const [dropTarget, setDropTarget] = useState(null);
  const dragging = useRef(null);
  const picker = useRef(null);
  const current = useRef(null);

  async function refresh(action) {
    setMenu(null);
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
      setHighlight(null);
      dragging.current = null;
      setDropTarget(null);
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
  const entries = sortedEntries([...subfolders, ...files], sort);
  const path = [];
  for (let item = folder; item; item = folders.get(item.parentId)) path.unshift(item.name);
  const address = path.join(' \\ ');
  const disabled = !data || !!busy;

  function openFolder(id) {
    setSelected(id);
    setHighlight(null);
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

  function createFolder(name, parentId, signal) {
    return fetchApi('/cloud/folders', {
      method: 'POST', body: JSON.stringify({ name, parentId }), signal,
    });
  }

  function newFolder() {
    const name = window.prompt('새 폴더 이름')?.trim();
    if (!name) return;
    refresh(async signal => {
      await createFolder(name, folder.id, signal);
      if (!signal.aborted) setExpanded(previous => new Set(previous).add(folder.id));
    });
  }

  function upload(items, destination) {
    if (!items.length || disabled) return;
    refresh(signal => uploadEntries(items, destination, async (file, parentId) => {
      signal.throwIfAborted();
      setBusy(file.name + ' 업로드 중…');
      await fetchApi('/cloud?' + new URLSearchParams({ name: file.name, parentId }), {
        method: 'PUT', body: file, headers: { 'Content-Type': 'application/octet-stream' }, signal,
      });
    }, (name, parentId) => createFolder(name, parentId, signal), signal));
  }

  function newText() {
    const name = window.prompt('텍스트 문서 이름', '새 텍스트 문서.txt')?.trim();
    if (name) upload([new File([], /\.txt$/i.test(name) ? name : name + '.txt')], folder.id);
  }

  function update(item, fields) {
    refresh(async signal => {
      await fetchApi('/cloud/' + item.id, { method: 'PATCH', body: JSON.stringify(fields), signal });
      if (!signal.aborted && fields.parentId) {
        setHighlight(null);
        setExpanded(previous => new Set(previous).add(fields.parentId));
      }
    });
  }

  function rename(item) {
    const name = window.prompt('이름 바꾸기', item.name)?.trim();
    if (name && name !== item.name) update(item, { name });
  }

  function activate(item) {
    if (item.kind === 'folder') return openFolder(item.id);
    const link = document.createElement('a');
    link.href = apiUrl('/cloud/' + item.id);
    link.download = item.name;
    link.click();
  }

  function dragSource(item) {
    return {
      draggable: !disabled && item !== root,
      onDragStart(event) {
        if (disabled || item === root) return event.preventDefault();
        setMenu(null);
        dragging.current = item;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData(dragType, item.id);
        setHighlight(item.id);
      },
      onDragEnd() {
        dragging.current = null;
        setDropTarget(null);
      },
    };
  }

  function dropZone(id) {
    return {
      'data-drop': dropTarget === id || undefined,
      onDragOver(event) {
        event.preventDefault();
        event.stopPropagation();
        const inside = dragging.current;
        let allowed = !disabled && id && (inside || event.dataTransfer.types.includes('Files'));
        if (inside && (inside.parentId || root.id) === id) allowed = false;
        if (inside?.kind === 'folder') {
          for (let target = folders.get(id); target; target = folders.get(target.parentId))
            if (target.id === inside.id) allowed = false;
        }
        event.dataTransfer.dropEffect = allowed ? (inside ? 'move' : 'copy') : 'none';
        setDropTarget(allowed ? id : null);
      },
      onDragLeave(event) {
        if (!event.currentTarget.contains(event.relatedTarget)) setDropTarget(previous => previous === id ? null : previous);
      },
      onDrop(event) {
        event.preventDefault();
        event.stopPropagation();
        const item = dragging.current;
        dragging.current = null;
        setDropTarget(null);
        if (disabled || !id) return;
        if (item && event.dataTransfer.getData(dragType) === item.id) {
          if ((item.parentId || root.id) !== id) update(item, { parentId: id });
        } else upload(droppedEntries(event.dataTransfer), id);
      },
    };
  }

  function contextMenu(event, item = null) {
    if (disabled) return;
    event.preventDefault();
    event.stopPropagation();
    setHighlight(item?.id ?? null);
    setMenu({ x: event.clientX, y: event.clientY, focus: true, item });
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
      <div className="explorer-tree-row" {...dropZone(item.id)} style={{ paddingLeft: depth * 16 + 4 }}>
        {items ? <button className="explorer-expander" aria-label={item.name + (opened ? ' 접기' : ' 펼치기')}
          aria-expanded={opened} onClick={() => toggle(item.id)}>{opened ? '−' : '+'}</button> : <span className="explorer-tree-spacer"/>}
        <button {...dragSource(item)} className={'explorer-node' + (active ? ' selected' : '')} aria-current={active ? 'page' : undefined}
          disabled={disabled} onClick={() => openFolder(item.id)} title={item.name}>
          <img draggable={false} src={folderIcon} alt=""/><span>{item.name}</span>
        </button>
      </div>
      {opened && items?.map(child => branch(child, depth + 1))}
    </div>;
  }

  const chooseFiles = () => picker.current.click();
  const reload = () => refresh();
  const viewItems = Object.entries(views).map(([key, label]) => ({
    label, checked: view === key, icon: view === key ? '✓' : '', action: () => setView(key),
  }));
  const backgroundMenu = [
    { label: '보기', items: viewItems },
    { label: '정렬 기준', items: [
      ...Object.entries(sortKeys).map(([key, label]) => ({
        label, checked: sort.key === key, action: () => setSort({ ...sort, key }),
      })),
      { label: '오름차순', checked: !sort.descending, separator: true, action: () => setSort({ ...sort, descending: false }) },
      { label: '내림차순', checked: sort.descending, action: () => setSort({ ...sort, descending: true }) },
    ] },
    { label: '새로 고침', icon: '↻', action: reload },
    { label: '새로 만들기', separator: true, items: [
      { label: '폴더', icon: '+', action: newFolder },
      { label: '텍스트 문서', icon: '▤', action: newText },
    ] },
    { label: '파일 업로드…', icon: '↑', action: chooseFiles },
  ];
  const menuItems = menu?.item ? [
    { label: menu.item.kind === 'folder' ? '열기' : '다운로드', action: () => activate(menu.item) },
    { label: '이름 바꾸기', action: () => rename(menu.item) },
    { label: '삭제', separator: true, icon: '×', action: () => remove(menu.item) },
  ] : backgroundMenu;

  return <AppWindow {...props} title="파일탐색기" icon={folderIcon} className="document-window cloud-window" width={860} height={570}
    maximized={maximized} onMaximizedChange={setMaximized} closable={!busy}
    footer={<div className="cloud-status" role="status" style={{ '--used': data?.used ? 'max(1px, ' + data.used / data.limit * 100 + '%)' : '0%' }}>
      <div className="cloud-caption">{busy || (data && (subfolders.length + '개 폴더, ' + files.length + '개 파일 (' + mb(data.used) + 'MB/' + mb(data.limit) + 'MB)'))}</div>
    </div>}>
    {menu && !props.minimized && <CloudMenu point={menu} items={menuItems} onClose={() => setMenu(null)}/>}
    <DocumentMenuBar viewItems={viewItems} fileItems={[
      { label: '새 폴더…', icon: '+', disabled, action: newFolder },
      { label: '파일 업로드…', icon: '↑', disabled, action: chooseFiles },
      { label: '현재 폴더 삭제', icon: '×', disabled: disabled || folder === root, action: () => remove(folder) },
      { label: '새로 고침', icon: '↻', separator: true, disabled: !!busy, action: reload },
    ]} maximized={maximized} onMaximize={() => setMaximized(true)} onRestore={() => setMaximized(false)}
      onMinimize={props.onMinimize} onClose={busy ? undefined : props.onClose}/>
    <input hidden type="file" multiple ref={picker} onChange={event => { upload(Array.from(event.target.files), folder.id); event.target.value = ''; }}/>
    <div className="explorer-toolbar">
      <div className="explorer-address" title={address}><img draggable={false} src={folderIcon} alt=""/><span>{address}</span></div>
      <button aria-pressed={treeVisible} aria-controls="cloud-tree" aria-expanded={treeVisible} onClick={() => setTreeVisible(value => !value)}>폴더</button>
      <button {...dropZone(folder.parentId)} title="상위 폴더" aria-label="상위 폴더" disabled={disabled || folder === root} onClick={() => openFolder(folder.parentId)}>↑</button>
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
        <div className="cloud-list" tabIndex={0} {...dropZone(folder.id)} onContextMenu={event => contextMenu(event)}
          onClick={() => setHighlight(null)}>
          {error && <p role="alert">{error}</p>}
          {needsLogin && !busy && <button className="win98-button" onClick={onLogin}>로그인 / 회원가입</button>}
          {data && view === 'details' && <div className="cloud-columns">
            {Object.entries(sortKeys).map(([key, label]) => <button key={key}
              onClick={() => setSort({ key, descending: sort.key === key && !sort.descending })}>
              {label}{sort.key === key && (sort.descending ? ' ▾' : ' ▴')}
            </button>)}
          </div>}
          <div className={'cloud-items cloud-view-' + view}>
            {entries.map(item => {
              const isFolder = item.kind === 'folder';
              return <button type="button" key={item.id} className="cloud-item" aria-pressed={highlight === item.id}
                disabled={disabled} title={item.name} {...dragSource(item)} {...(isFolder ? dropZone(item.id) : {})}
                onClick={event => {
                  event.stopPropagation();
                  setHighlight(item.id);
                  if (event.detail === 0 || event.nativeEvent.pointerType === 'touch') activate(item);
                }}
                onDoubleClick={() => activate(item)} onContextMenu={event => contextMenu(event, item)}
                onKeyDown={event => {
                  if (event.key === 'Delete') remove(item);
                  if (event.key === 'F2') { event.preventDefault(); rename(item); }
                }}>
                <span className="cloud-name">
                  <img draggable={false} src={isFolder ? folderIcon : '/images/icon/file_lines.png'} alt=""/>
                  <span>{item.name}</span>
                </span>
                {view === 'details' && <>
                  <span>{isFolder ? '' : bytes(item.size)}</span>
                  <span>{fileType(item)}</span>
                  <span>{dateFormat.format(item.time)}</span>
                </>}
              </button>;
            })}
          </div>
          {data && !entries.length && !error && <p>빈 폴더입니다.</p>}
        </div>
      </section>
    </div>
  </AppWindow>;
}
