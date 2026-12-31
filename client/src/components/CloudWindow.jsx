import { useEffect, useRef, useState } from 'react';
import { apiUrl, fetchApi, uploadFile } from '../api';
import { AppWindow } from './app-window';
import DocumentMenuBar from './document/DocumentMenuBar';
import CloudMenu from './CloudMenu';
import { CloudColumns, CloudStatus, NameEditor } from './CloudControls';
import { defaultName, droppedEntries, fileType, sortedEntries, sortKeys, uploadEntries, views } from './cloudFiles';
import '../style/document.css';
import '../style/cloud.css';

const folderIcon = '/images/icon/directory_open_1.png';
const dateFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'short', timeStyle: 'short', hour12: false });
const dragType = 'application/x-cloud-entry';
const root = { id: 'root', name: '파일탐색기' };

function fileAddress(item) {
  return new URL(apiUrl('/cloud/' + item.id), document.baseURI).href;
}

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
  const [copyNotice, setCopyNotice] = useState(null);
  const [highlight, setHighlight] = useState(null);
  const [dropTarget, setDropTarget] = useState(null);
  const [editor, setEditor] = useState(null);
  const [widths, setWidths] = useState(null);
  const [progress, setProgress] = useState(null);
  const renameTimer = useRef(null);
  const touch = useRef(false);
  const dragging = useRef(null);
  const picker = useRef(null);
  const current = useRef(null);

  useEffect(() => {
    const cancel = () => clearTimeout(renameTimer.current);
    document.addEventListener('pointerdown', cancel, true);
    document.addEventListener('keydown', cancel, true);
    return () => {
      cancel();
      document.removeEventListener('pointerdown', cancel, true);
      document.removeEventListener('keydown', cancel, true);
    };
  }, []);

  useEffect(() => {
    if (!copyNotice?.copied) return;
    const timer = setTimeout(() => setCopyNotice(null), 2200);
    return () => clearTimeout(timer);
  }, [copyNotice]);

  async function refresh(action) {
    setCopyNotice(null);
    clearTimeout(renameTimer.current);
    setMenu(null);
    setProgress(null);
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
      if (!signal.aborted) { setProgress(null); setBusy(''); }
    }
  }

  useEffect(() => {
    const reset = () => {
      setData(null);
      setEditor(null);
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
  const draft = editor?.item.id === 'draft' ? editor.item : null;
  if (draft && editor.tree) {
    if (!children.has(draft.parentId)) children.set(draft.parentId, []);
    children.get(draft.parentId).push(draft);
  }
  const folder = folders.get(selected) || root;
  const subfolders = (children.get(folder.id) || []).filter(item => item !== draft);
  const files = data?.files.filter(file => (file.parentId || root.id) === folder.id) || [];
  const entries = sortedEntries([...subfolders, ...files], sort);
  if (draft && !editor.tree && draft.parentId === folder.id) entries.push(draft);
  const columnStyle = widths && view === 'details' ? {
    '--columns': widths.map(width => width + 'px').join(' '),
    '--table-width': widths.reduce((sum, width) => sum + width, 0) + 'px',
  } : undefined;
  const path = [], ancestors = [];
  for (let item = folder; item; item = folders.get(item.parentId)) { path.unshift(item.name); ancestors.push(item.id); }
  const address = path.join(' \\ ');
  const disabled = !data || !!busy;
  const uploadReason = !data ? '' : !data.uploadAllowed ? '업로드 권한이 없습니다.' :
    data.used >= data.limit ? '저장 공간이 부족합니다.' : '';
  const uploadDisabled = disabled || !!uploadReason;

  function openFolder(id) {
    setCopyNotice(null);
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

  function startNew(isFolder, tree = false, parent = folder) {
    if (uploadDisabled) return;
    const siblings = parent.id === folder.id ? entries : children.get(parent.id) || [];
    const item = { id: 'draft', kind: isFolder ? 'folder' : 'file', parentId: parent.id, name: defaultName(siblings, isFolder) };
    setError('');
    setHighlight(null);
    setExpanded(previous => new Set([...previous, ...(tree ? [parent.id] : ancestors)]));
    setEditor({ item, tree });
  }

  function newFolder() { startNew(true); }
  function newText() { startNew(false); }

  function rename(item, tree = false) {
    if (disabled || item === root) return;
    setError('');
    setEditor({ item, tree });
  }

  function finishEdit(name) {
    const { item } = editor;
    setEditor(null);
    if (!name) return;
    if (item !== draft) {
      if (name !== item.name) update(item, { name });
    } else if (item.kind === 'folder') {
      refresh(async signal => {
        const created = await createFolder(name, item.parentId, signal);
        if (!signal.aborted) setHighlight(created.id);
      });
    } else {
      upload([new File([], /\.txt$/i.test(name) ? name : name + '.txt')], item.parentId);
    }
  }

  function upload(items, destination) {
    if (!items.length || uploadDisabled) return;
    refresh(signal => {
      setBusy('업로드 준비 중…');
      return uploadEntries(items, destination,
        (file, parentId, report) => uploadFile('/cloud?' + new URLSearchParams({ name: file.name, parentId }), file, signal, report),
        (name, parentId) => createFolder(name, parentId, signal), signal,
        state => { if (!signal.aborted) setProgress(state); });
    });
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

  async function copyAddress(item) {
    const url = fileAddress(item);
    const { signal } = current.current;
    try {
      await navigator.clipboard.writeText(url);
      if (!signal.aborted) setCopyNotice({ copied: true });
    } catch {
      if (!signal.aborted) setCopyNotice({ url });
    }
  }

  function activate(item) {
    if (item.kind === 'folder') return openFolder(item.id);
    const link = document.createElement('a');
    link.href = fileAddress(item);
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
        let allowed = !disabled && id && (inside || (!uploadDisabled && event.dataTransfer.types.includes('Files')));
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

  function contextMenu(event, item = null, tree = false) {
    if (disabled) return;
    event.preventDefault();
    event.stopPropagation();
    if (!tree) setHighlight(item?.id ?? null);
    setMenu({ x: event.clientX, y: event.clientY, focus: true, item, tree });
  }

  function remove(item) {
    if (item === root || disabled) return;
    const subtree = new Set();
    let expected;
    let message = '“' + item.name + '” 파일을 삭제할까요?';
    if (item.kind === 'folder') {
      subtree.add(item.id);
      for (const parent of subtree) {
        for (const child of children.get(parent) || []) subtree.add(child.id);
      }
      expected = {
        folders: subtree.size - 1,
        files: data.files.filter(file => subtree.has(file.parentId)).length,
      };
      message = '“' + item.name + '” 폴더를 삭제할까요?';
      if (expected.files || expected.folders)
        message += '\n하위 폴더 ' + expected.folders + '개와 파일 ' + expected.files + '개도 모두 삭제됩니다. 복구할 수 없습니다.';
    }
    if (!window.confirm(message)) return;
    refresh(async signal => {
      await fetchApi('/cloud/' + item.id, { method: 'DELETE', body: expected && JSON.stringify({ expected }), signal });
      if (signal.aborted) return;
      if (subtree.has(selected)) openFolder(item.parentId);
      setExpanded(previous => new Set([...previous].filter(id => !subtree.has(id))));
      setHighlight(null);
    });
  }

  function branch(item, depth = 0) {
    const editing = editor?.tree && editor.item.id === item.id;
    const items = children.get(item.id);
    const active = item.id === (menu?.tree ? menu.item.id : folder.id);
    const opened = expanded.has(item.id);
    return <div className="explorer-branch" key={item.id}>
      <div className="explorer-tree-row" {...dropZone(item.id)} onContextMenu={event => contextMenu(event, item, true)} style={{ paddingLeft: depth * 16 + 4 }}>
        {items ? <button className="explorer-expander" aria-label={item.name + (opened ? ' 접기' : ' 펼치기')}
          aria-expanded={opened} onClick={() => toggle(item.id)}>{opened ? '−' : '+'}</button> : <span className="explorer-tree-spacer"/>}
        {editing ? <div className="explorer-node cloud-tree-edit">
          <img src={folderIcon} alt=""/><NameEditor item={editor.item} onFinish={finishEdit}/>
        </div> : <button {...dragSource(item)} className={'explorer-node' + (active ? ' selected' : '')} aria-current={active ? 'page' : undefined}
          disabled={disabled} title={item.name} onClick={() => openFolder(item.id)}
          onKeyDown={event => {
            if (event.key === 'F2') { event.preventDefault(); rename(item, true); }
          }}>
          <img draggable={false} src={folderIcon} alt=""/><span>{item.name}</span>
        </button>}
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
    { label: '새로 만들기', disabled: uploadDisabled, separator: true, items: [
      { label: '폴더', icon: '+', action: newFolder },
      { label: '텍스트 문서', icon: '▤', action: newText },
    ] },
    { label: '파일 업로드…', icon: '↑', disabled: uploadDisabled, action: chooseFiles },
  ];
  const selection = !disabled && !editor && entries.find(entry => entry.id === highlight);
  const actions = [
    { label: '삭제', disabled: !selection, action: () => remove(selection) },
    { label: '주소 복사', disabled: !selection || selection.kind === 'folder', action: () => copyAddress(selection) },
  ];
  const menuItems = menu?.tree ? [
    { label: '새 폴더 만들기', icon: '+', disabled: uploadDisabled, action: () => startNew(true, true, menu.item) },
    ...(menu.item === root ? [] : [
      { label: '이름 변경', action: () => rename(menu.item, true) },
      { label: '폴더 삭제', separator: true, icon: '×', action: () => remove(menu.item) },
    ]),
  ] : menu?.item ? [
    { label: menu.item.kind === 'folder' ? '열기' : '다운로드', action: () => activate(menu.item) },
    ...(menu.item.kind === 'folder' ? [] : [
      { label: '파일 주소 복사', action: () => copyAddress(menu.item) },
    ]),
    { label: '이름 바꾸기', action: () => rename(menu.item) },
    { label: '삭제', separator: true, icon: '×', action: () => remove(menu.item) },
  ] : backgroundMenu;

  return <AppWindow {...props} title="파일탐색기" icon={folderIcon} className="document-window cloud-window" width={860} height={570}
    maximized={maximized} onMaximizedChange={setMaximized} closable={!busy}
    footer={<CloudStatus data={data} busy={busy} progress={progress} folders={subfolders.length} files={files.length}/>}>
    {menu && !props.minimized && <CloudMenu point={menu} items={menuItems} onClose={() => setMenu(null)}/>}
    <DocumentMenuBar actions={actions} viewItems={viewItems} fileItems={[
      { label: '새 폴더…', icon: '+', disabled: uploadDisabled, action: newFolder },
      { label: '파일 업로드…', icon: '↑', disabled: uploadDisabled, action: chooseFiles },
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
      <button disabled={uploadDisabled} onClick={newFolder}>새 폴더</button>
      <button disabled={uploadDisabled} onClick={chooseFiles}>파일 업로드</button>
    </div>
    <div className={'explorer-panes' + (treeVisible ? '' : ' tree-hidden')}>
      <aside id="cloud-tree" className="explorer-tree" aria-label="폴더 탐색" hidden={!treeVisible}>
        <div className="explorer-pane-heading">폴더</div>
        <div className="explorer-tree-scroll">{branch(root)}</div>
      </aside>
      <section className="explorer-editor-pane" aria-label="파일 목록">
        <div className="explorer-pane-heading cloud-heading" aria-live="polite">
          {copyNotice?.copied ? '파일 주소를 복사했습니다.' : folder.name}
        </div>
        {uploadReason && !error && <div className="explorer-readonly" role="status">{uploadReason}</div>}
        {copyNotice?.url && <div className="cloud-copy">
          <label>주소를 직접 복사하세요
            <input autoFocus readOnly value={copyNotice.url} onFocus={event => event.target.select()}/>
          </label>
          <button className="win98-button" onClick={() => setCopyNotice(null)}>닫기</button>
        </div>}
        <div className="cloud-list" style={columnStyle} tabIndex={0} {...dropZone(folder.id)} onContextMenu={event => contextMenu(event)}
          onClick={() => setHighlight(null)}>
          {error && <p role="alert">{error}</p>}
          {needsLogin && !busy && <button className="win98-button" onClick={onLogin}>로그인 / 회원가입</button>}
          {data && view === 'details' && <CloudColumns sort={sort} setSort={setSort} setWidths={setWidths}/>}
          <div className={'cloud-items cloud-view-' + view}>
            {entries.map(item => {
              const isFolder = item.kind === 'folder';
              if (editor && !editor.tree && editor.item.id === item.id) return <div key={item.id} className="cloud-item cloud-edit-row">
                <span className="cloud-name">
                  <img src={isFolder ? folderIcon : '/images/icon/file_lines.png'} alt=""/>
                  <NameEditor item={editor.item} onFinish={finishEdit}/>
                </span>
              </div>;
              return <button type="button" key={item.id} className="cloud-item" aria-pressed={highlight === item.id}
                disabled={disabled} title={item.name} {...dragSource(item)} {...(isFolder ? dropZone(item.id) : {})}
                onPointerDown={event => { touch.current = event.pointerType === 'touch'; }}
                onClick={event => {
                  event.stopPropagation();
                  setHighlight(item.id);
                  if (event.detail === 0) activate(item);
                  else if (touch.current || event.nativeEvent.pointerType === 'touch') {
                    if (highlight === item.id) activate(item);
                  }
                  else if (event.detail === 1 && highlight === item.id && event.target.closest('.cloud-name span')) {
                    renameTimer.current = setTimeout(() => rename(item), 450);
                  }
                }}
                onDoubleClick={() => { if (!touch.current) activate(item); }} onContextMenu={event => contextMenu(event, item)}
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
