import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useEditor, EditorContent, NodeViewWrapper, ReactNodeViewRenderer } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { EditorState } from 'prosemirror-state';
import { AppWindow } from '../app-window';
import { CodeBlock, TextStyle, FontSize, ChildNote, LabImage } from './documentNodes';
import { fetchApi } from '../../api';
import '../../style/document.css';
import DocumentSlashMenu from './DocumentSlashMenu';
import { createDebouncedDocumentSave } from './documentAutosave';
import { Color } from '@tiptap/extension-text-style';
import DocumentEditorToolbar from './DocumentEditorToolbar';
import { DocumentBehavior, DocumentDragHandle } from './documentEditorExtensions';
import { normalizeChildPageBlocks, serializeChildPageBlocks } from './documentPageBlocks';
import DocumentMenuBar from './DocumentMenuBar';
import { exportDocument } from './exportDocument';
import { AttachmentBlock } from '../AttachmentBlock';
import { connectSharedDocument, rememberRange, SharedHistory, sharedUndoManager } from './sharedDocument';

const folderIcon = '/images/icon/directory_open_1.png';
const meetingRoomId = 'meeting-room';
const ExplorerNotes = createContext([]);
function PageLinkView({ node }) {
  const notes = useContext(ExplorerNotes);
  const { noteId, title, icon } = node.attrs;
  const linked = notes.find(note => note.id === noteId);
  return <NodeViewWrapper data-child-note="true" data-note-id={noteId} role="link" tabIndex={0} contentEditable={false}>
    <span data-child-note-box="true">
      <img data-child-note-icon="true" src={(linked ? linked.icon : icon) || '/images/icon/file_lines.png'} alt="" draggable={false}/>
      {(linked ? linked.title : title) || '(제목 없음)'}
    </span>
  </NodeViewWrapper>;
}
const ProtectedCodeBlock = CodeBlock.extend({
  addKeyboardShortcuts() {
    const shortcuts = { ...this.parent?.() };
    delete shortcuts.Backspace;
    return shortcuts;
  },
});
const PageLink = ChildNote.extend({
  name: 'childPageBlock',
  group: 'block',
  inline: false,
  draggable: true,
  addAttributes() {
    return { ...this.parent?.(), icon: { default: null } };
  },
  parseHTML() { return [{ tag: '[data-child-note]' }]; },
  addNodeView() { return ReactNodeViewRenderer(PageLinkView); },
  renderHTML({ HTMLAttributes }) {
    return ['div', {
      'data-child-note': 'true', 'data-note-id': HTMLAttributes.noteId,
      role: 'link', tabindex: '0', contenteditable: 'false',
    }, ['span', { 'data-child-note-box': 'true' },
      ['img', { 'data-child-note-icon': 'true', src: HTMLAttributes.icon || '/images/icon/file_lines.png', alt: '', draggable: 'false' }],
      HTMLAttributes.title || '(제목 없음)']];
  },
});
export default function DocumentWindow({ onClose, onHelp, pageId = 'root', onPageChange, ...windowProps }) {
  const [notes, setNotes] = useState([]);
  const [treeVisible, setTreeVisible] = useState(true);
  const [maximized, setMaximized] = useState(false);
  const [exporting, setExporting] = useState(false);
  const exportInProgress = useRef(false);
  const [expanded, setExpanded] = useState(new Set(['root']));
  const [selection, setSelection] = useState({ id: 'root', folder: true, title: '메모장' });
  const [user, setUser] = useState(null);
  const [loadingTree, setLoadingTree] = useState(true);
  const [treeError, setTreeError] = useState('');
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [removedRemotely, setRemovedRemotely] = useState(false);
  const [message, setMessage] = useState('왼쪽에서 파일을 선택하세요.');
  const request = useRef(0);
  const draft = useRef(null);
  const autosave = useRef(null);
  const transitioning = useRef(false);
  const creating = useRef(false);
  const openedLink = useRef('root');
  const openingLink = useRef(false);
  const openPage = useRef(null);
  const deletingPage = useRef(false);
  const uploadTask = useRef(null);
  const uploadHandler = useRef(null);
  const imageInput = useRef(null);
  const imageTarget = useRef(null);
  const fileInput = useRef(null);
  const fileDialog = useRef(null);
  const [queuedFiles, setQueuedFiles] = useState(null);
  const queuedBytes = (queuedFiles || []).reduce((total, file) => total + file.size, 0);
  const queueOverLimit = queuedBytes > 1 * 1024 ** 3 || (queuedFiles?.length || 0) > 100;
  useEffect(() => {
    if (queuedFiles !== null && !fileDialog.current?.open) fileDialog.current?.showModal();
    if (queuedFiles === null && fileDialog.current?.open) fileDialog.current.close();
  }, [queuedFiles]);
  const fileTarget = useRef(null);
  const attachmentHandler = useRef(null);
  const selectedNote = notes.find(note => note.id === selection.id);
  const sharedSelection = Boolean(selectedNote?.editors);
  const hasPermission = sharedSelection
    ? selectedNote.editors.includes(user?.username)
    : user?.isAdmin === true || Boolean(user?.username && selectedNote?.owner === user.username);
  const canEdit = hasPermission && !removedRemotely;
  const editable = canEdit && loaded && !loading && !leaving && !uploading && !deleting;
  const editor = useEditor({
    extensions: [StarterKit.configure({ codeBlock: false }), ProtectedCodeBlock, TextStyle, Color, FontSize, PageLink, LabImage, AttachmentBlock, SharedHistory,
      DocumentDragHandle, DocumentBehavior.configure({ onFiles: (files, range) => uploadHandler.current?.(files, range), onAttachments: (files, range) => attachmentHandler.current?.(files, range) })],
    content: '', editable,
    onUpdate: ({ editor: current, transaction }) => {
      if (!transaction.docChanged || !current.isEditable || !draft.current || draft.current.shared) return;
      draft.current = { ...draft.current, content: current.getJSON() };
      autosave.current?.enqueue(draft.current);
    },
  });
  useEffect(() => {
    const saver = createDebouncedDocumentSave(
      snapshot => snapshot.shared
        ? snapshot.shared.save()
        : fetchApi('/lab/save', { method: 'POST', body: JSON.stringify({ ...snapshot, content: serializeChildPageBlocks(snapshot.content) }) }),
      (state, error) => {
        setDirty(state !== 'saved');
        setMessage(state === 'saved' ? '자동 저장되었습니다.' : state === 'saving' ? '자동 저장 중…' : state === 'error' ? `자동 저장 실패: ${error.message} — 변경 내용을 유지했습니다.` : '입력이 끝나면 자동 저장합니다…');
      },
    );
    autosave.current = saver;
    return () => saver.dispose();
  }, []);
  async function loadTree() {
    setLoadingTree(true); setTreeError('');
    try {
      const data = await fetchApi('/lab/tree');
      if (!Array.isArray(data)) throw new Error('파일 목록 응답이 올바르지 않습니다.');
      setNotes(data);
    } catch (error) { setTreeError(error.message); }
    finally { setLoadingTree(false); }
  }
  useEffect(() => { loadTree(); }, []);
  useEffect(() => {
    if (!loaded || !sharedSelection || removedRemotely) return;
    const active = draft.current;
    if (!active?.shared) return;
    const controller = new AbortController();
    let busy = false;
    let ticks = 0;
    const interval = setInterval(async () => {
      if (busy || draft.current?.shared !== active.shared) return;
      busy = true;
      try {
        const data = await active.shared.pull(controller.signal);
        if (data && !controller.signal.aborted && draft.current?.shared === active.shared) {
          const { title, icon } = data;
          setSelection(previous => previous.id === data.id ? { ...previous, title, icon } : previous);
          setNotes(previous => previous.map(note => note.id === data.id ? { ...note, title, icon } : note));
        }
        if (++ticks % 4 === 0) {
          const tree = await fetchApi(`/lab/tree?scope=${meetingRoomId}`, { signal: controller.signal, cache: 'no-store' });
          if (!controller.signal.aborted && draft.current?.shared === active.shared) {
            setNotes(previous => [
              ...previous.filter(note => !note.editors),
              ...tree.map(note => note.id === active.id
                ? previous.find(item => item.id === active.id) || note
                : note),
            ]);
          }
        }
      } catch (error) {
        if (!controller.signal.aborted && draft.current?.shared === active.shared) {
          if (error.status === 404) {
            setRemovedRemotely(true);
            setNotes(previous => {
              const removed = new Set([active.id]);
              let size = 0;
              while (size !== removed.size) {
                size = removed.size;
                previous.forEach(note => { if (removed.has(note.parentId)) removed.add(note.id); });
              }
              return previous.filter(note => !removed.has(note.id));
            });
            setMessage('다른 사용자가 이 문서를 삭제했습니다.');
          } else setMessage(`공동 편집 동기화 실패: ${error.message}`);
        }
      } finally { busy = false; }
    }, 750);
    return () => { controller.abort(); clearInterval(interval); };
  }, [loaded, selection.id, sharedSelection, removedRemotely]);
  useEffect(() => {
    const refreshUser = () => fetchApi('/auth/me').then(setUser).catch(() => setUser(null));
    refreshUser(); window.addEventListener('focus', refreshUser);
    window.addEventListener('auth-changed', refreshUser);
    return () => { window.removeEventListener('focus', refreshUser); window.removeEventListener('auth-changed', refreshUser); };
  }, []);
  useLayoutEffect(() => { editor?.setEditable(editable); }, [editor, editable]);
  useEffect(() => {
    if (!dirty && !uploading) return;
    const warn = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, uploading]);
  useEffect(() => () => { request.current++; draft.current?.shared?.disconnect(); }, []);
  function saveBody() {
    if (!draft.current || draft.current.shared) return;
    draft.current = { ...draft.current, content: editor.getJSON() };
    autosave.current.enqueue(draft.current);
  }
  async function finishPending() {
    if (transitioning.current) return false;
    transitioning.current = true; setLeaving(true);
    try { await uploadTask.current; await autosave.current?.wait(); return true; }
    catch (error) {
      if (draft.current?.shared && error.status === 404 && window.confirm('문서가 삭제되어 변경 내용을 저장할 수 없습니다. 편집 화면을 나갈까요?')) {
        autosave.current.discard();
        return true;
      }
      return false;
    }
    finally { transitioning.current = false; if (!creating.current) setLeaving(false); }
  }
  async function uploadImages(files, range) {
    if (!canEdit || !loaded || leaving || uploadTask.current || !draft.current) return;
    const id = draft.current.id;
    setUploading(true); setMessage('이미지를 업로드하는 중…');
    const task = (async () => {
      let target = rememberRange(editor, range);
      for (const file of files) {
        if (!file.type.startsWith('image/')) continue;
        const body = new FormData(); body.append('file', file);
        const data = await fetchApi(`/lab/image/upload?noteId=${encodeURIComponent(id)}`, { method: 'POST', body });
        if (editor.isDestroyed || draft.current?.id !== id) return;
        editor.commands.insertContentAt(target(), { type: 'labImage', attrs: { src: data.url, filename: data.filename, alt: file.name, width: null } });
        target = rememberRange(editor, editor.state.selection.to);
        saveBody();
      }
    })();
    uploadTask.current = task;
    try { await task; }
    catch (error) { setMessage(`이미지 업로드 실패: ${error.message}`); }
    finally { uploadTask.current = null; setUploading(false); }
  }
  useEffect(() => { uploadHandler.current = uploadImages; });
  async function uploadFiles(files, range) {
    if (!editable || uploadTask.current || !draft.current || !files.length) return;
    if (files.length > 100 || files.reduce((total, file) => total + file.size, 0) > 1 * 1024 ** 3) {
      setMessage('1회 업로드는 총 1GB, 최대 100개 파일까지 가능합니다.'); return;
    }
    const id = draft.current.id;
    const target = rememberRange(editor, range);
    setUploading(true); setMessage('파일을 업로드하는 중… 완료될 때까지 기다려 주세요.');
    const task = (async () => {
      const body = new FormData();
      files.forEach(file => body.append('files', file));
      const result = await fetchApi(`/lab/file/upload?noteId=${encodeURIComponent(id)}`, { method: 'POST', body });
      if (editor.isDestroyed || draft.current?.id !== id) return;
      const inserted = editor.commands.insertContentAt(target(), result.files.map(file => ({ type: 'attachmentBlock', attrs: { url: file.url, name: file.name, size: file.size } })));
      if (!inserted) throw new Error('파일 블록을 삽입하지 못했습니다.');
      saveBody();
    })();
    uploadTask.current = task;
    try { await task; }
    catch (error) { setMessage(`파일 업로드 실패: ${error.message}`); }
    finally { uploadTask.current = null; setUploading(false); }
  }
  useEffect(() => { attachmentHandler.current = uploadFiles; });
  function chooseFile(range) {
    fileTarget.current = { id: selection.id, range: rememberRange(editor, range) };
    setQueuedFiles([]);
  }
  function chooseImage(range) {
    imageTarget.current = { id: selection.id, range: rememberRange(editor, range) };
    imageInput.current?.click();
  }
  function deleteImage(event) {
    const attachmentButton = event.target.closest('[data-attachment-delete]');
    if (attachmentButton) {
      event.preventDefault(); event.stopPropagation();
      if (!editor?.isEditable) return true;
      let position = null;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'attachmentBlock' && editor.view.nodeDOM(pos)?.contains(attachmentButton)) { position = pos; return false; }
      });
      if (position !== null) deleteAttachment(editor.state.doc.nodeAt(position)?.attrs);
      return true;
    }
    const button = event.target.closest('[data-lab-image-delete]');
    if (!button || !editor?.isEditable) return false;
    event.preventDefault(); event.stopPropagation();
    let position = null;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'labImage' && editor.view.nodeDOM(pos)?.contains(button)) { position = pos; return false; }
    });
    if (position !== null) editor.chain().focus().setNodeSelection(position).deleteSelection().run();
    // Retain the uploaded asset so undo and other references continue working.
    return true;
  }
  async function deleteAttachment(attrs) {
    if (!editable || deletingPage.current || !attrs?.url) return;
    if (!window.confirm(`“${attrs.name || '파일'}”을(를) 영구 삭제할까요?\n이 작업은 복구할 수 없습니다.`)) return;
    const match = attrs.url.match(/^\/api\/lab\/file\/([a-f0-9-]{36})$/);
    if (!match) return;
    deletingPage.current = true; setDeleting(true);
    try {
      if (!await finishPending()) return;
      await fetchApi(`/lab/file/${match[1]}`, { method: 'DELETE' });
      const ranges = [];
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'attachmentBlock' && node.attrs.url === attrs.url) ranges.push({ from: pos, to: pos + node.nodeSize });
      });
      const transaction = editor.state.tr;
      ranges.reverse().forEach(({ from, to }) => transaction.delete(from, to));
      // Deleted server files cannot be restored by undoing a document edit.
      editor.view.dispatch(transaction.setMeta('addToHistory', false));
      saveBody();
      if (draft.current.shared) sharedUndoManager(editor).clear();
      else editor.view.updateState(EditorState.create({ schema: editor.state.schema, doc: editor.state.doc, plugins: editor.state.plugins }));
      await autosave.current.wait();
      setMessage('첨부와 서버 원본 파일을 삭제했습니다.');
    } catch (error) { setMessage(`파일 삭제 처리 실패: ${error.message}`); }
    finally { deletingPage.current = false; setDeleting(false); }
  }
  function rename(title) {
    if (!canEdit || !loaded || leaving || uploading || deleting || !draft.current) return;
    draft.current = { ...draft.current, title };
    const id = draft.current.id;
    setSelection(previous => ({ ...previous, title }));
    setNotes(previous => previous.map(note => note.id === id ? { ...note, title } : note));
    if (draft.current.shared) draft.current.shared.changeMetadata({ title });
    else autosave.current?.enqueue(draft.current);
  }
  function changeIcon(icon) {
    if (!editable || !draft.current) return;
    draft.current = { ...draft.current, icon };
    const id = draft.current.id;
    setSelection(previous => ({ ...previous, icon }));
    setNotes(previous => previous.map(note => note.id === id ? { ...note, icon } : note));
    if (draft.current.shared) draft.current.shared.changeMetadata({ icon });
    else autosave.current?.enqueue(draft.current);
  }
  async function createChildPage(range) {
    if (!canEdit || !loaded || selection.id === 'root' || creating.current || deletingPage.current) return;
    creating.current = true;
    setMessage('새 페이지를 만드는 중…');
    const parentId = selection.id;
    const target = rememberRange(editor, range);
    try {
      if (!await finishPending()) return;
      setLeaving(true);
      const page = {
        id: crypto.randomUUID(), parentId, title: '새 페이지',
        content: { type: 'doc', content: [{ type: 'paragraph' }] },
      };
      setMessage('새 페이지를 만드는 중…');
      await fetchApi('/lab/save', { method: 'POST', body: JSON.stringify(page) });
      setNotes(previous => {
        if (previous.some(note => note.id === page.id)) return previous;
        const { owner, editors } = previous.find(note => note.id === parentId) || {};
        return [...previous, { id: page.id, parentId, title: page.title, owner, editors }];
      });
      setExpanded(previous => new Set([...previous, 'root', parentId]));
      const inserted = editor.commands.insertContentAt(target(), {
        type: 'childPageBlock', attrs: { noteId: page.id, title: page.title },
      });
      if (!inserted) throw new Error('하위 페이지 링크를 삽입하지 못했습니다.');
      saveBody();
      await open({ id: page.id, parentId, title: page.title, folder: false }, false, true);
    } catch (error) { setMessage(`새 페이지 생성 실패: ${error.message}`); }
    finally { creating.current = false; setLeaving(false); }
  }
  async function open(item, toggleBranch = false, fromCreation = false) {
    if ((creating.current || deletingPage.current) && !fromCreation) return;
    if (item.id === selection.id && loaded) { if (toggleBranch) toggle(item.id); return; }
    if (!await finishPending()) return;
    if (toggleBranch) toggle(item.id);
    const token = ++request.current;
    openedLink.current = item.id;
    setSelection(item); onPageChange?.(item.id); setDirty(false); setLoaded(false); setRemovedRemotely(false); setLoading(item.id !== 'root');
    draft.current?.shared?.disconnect();
    draft.current = null;
    editor?.commands.setContent('', { emitUpdate: false });
    if (item.id === 'root') { setMessage('왼쪽 폴더 트리에서 문서를 선택하세요.'); return; }
    setMessage('파일을 불러오는 중…');
    try {
      const data = await fetchApi(`/lab/${encodeURIComponent(item.id)}`);
      if (token !== request.current) return;
      const title = data.title ?? item.title;
      const icon = data.icon || null;
      if (!data.state) editor.commands.setContent(normalizeChildPageBlocks(data.content) || '', { emitUpdate: false });
      // Reset personal history before attaching the shared document plugins.
      editor.view.updateState(EditorState.create({
        schema: editor.state.schema, doc: editor.state.doc, plugins: editor.state.plugins,
      }));
      const shared = data.state ? connectSharedDocument(editor, data, () => autosave.current?.enqueue(draft.current, false)) : null;
      draft.current = { id: item.id, title, icon, ...(shared ? { shared } : { content: editor.getJSON() }) };
      setSelection(previous => ({ ...previous, title, icon }));
      setNotes(previous => previous.map(note => note.id === item.id ? { ...note, title, icon } : note));
      setLoaded(true); setMessage('파일을 불러왔습니다.');
    } catch (error) { if (token === request.current) setMessage(`열기 실패: ${error.message}`); }
    finally { if (token === request.current) setLoading(false); }
  }
  useLayoutEffect(() => { openPage.current = open; });
  useEffect(() => {
    if (!editor || loadingTree || openingLink.current || openedLink.current === pageId) return;
    const item = notes.find(note => note.id === pageId) || { id: pageId, title: pageId === 'root' ? '메모장' : '문서', folder: pageId === 'root' };
    const ancestors = new Set(['root']);
    let parent = item.parentId;
    while (parent && !ancestors.has(parent)) {
      ancestors.add(parent);
      parent = notes.find(note => note.id === parent)?.parentId;
    }
    openingLink.current = true;
    setExpanded(previous => new Set([...previous, ...ancestors]));
    void openPage.current(item).finally(() => { openingLink.current = false; });
  }, [editor, loadingTree, pageId, notes]);

  async function deleteCurrentPage() {
    if (!canEdit || selection.id === 'root' || creating.current || deletingPage.current) return;
    const targets = new Set([selection.id]);
    let count = 0;
    while (count !== targets.size) {
      count = targets.size;
      notes.forEach(note => { if (targets.has(note.parentId)) targets.add(note.id); });
    }
    if (!window.confirm(`“${selection.title || '제목 없음'}” 페이지와 모든 하위 페이지(총 ${targets.size}개)를 삭제할까요?\n삭제한 페이지는 복구할 수 없습니다.`)) return;
    deletingPage.current = true; setDeleting(true);
    try {
      if (!await finishPending()) return;
      const parentId = notes.find(note => note.id === selection.id)?.parentId;
      const result = await fetchApi(`/lab/delete/${encodeURIComponent(selection.id)}`, { method: 'DELETE' });
      const removed = new Set(result.deletedIds);
      draft.current?.shared?.disconnect();
      draft.current = null; setDirty(false); setLoaded(false);
      editor.commands.setContent('', { emitUpdate: false });
      setNotes(previous => previous.filter(note => !removed.has(note.id)));
      setExpanded(previous => new Set([...previous].filter(id => !removed.has(id))));
      const parent = notes.find(note => note.id === parentId && !removed.has(note.id));
      await open(parent || { id: 'root', title: '메모장', folder: true }, false, true);
      setMessage(`${removed.size}개 페이지를 삭제했습니다.`);
    } catch (error) { setMessage(`페이지 삭제 실패: ${error.message}`); }
    finally { deletingPage.current = false; setDeleting(false); }
  }
  function toggle(id) {
    setExpanded(previous => { const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }
  function followChildLink(event) {
    const link = event.target.closest('[data-child-note]');
    if (!link) return;
    if (event.type === 'keydown' && !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    const id = link.getAttribute('data-note-id');
    if (!id) return;
    const note = notes.find(item => item.id === id);
    setExpanded(previous => new Set([...previous, 'root', selection.id]));
    open(note || { id, title: link.textContent || '문서', folder: false });
  }
  const noteIds = new Set(notes.map(note => note.id));
  const roots = notes.filter(note => !note.parentId || !noteIds.has(note.parentId));
  roots.sort((a, b) => Number(a.id === meetingRoomId) - Number(b.id === meetingRoomId));
  const path = [], visited = new Set();
  let ancestor = selectedNote;
  while (ancestor && !visited.has(ancestor.id)) {
    visited.add(ancestor.id); path.unshift(ancestor.title); ancestor = notes.find(note => note.id === ancestor.parentId);
  }
  const address = `메모장${path.length ? ` \\ ${path.join(' \\ ')}` : ''}`;
  function row(item, depth, expandable = false) {
    const active = selection.id === item.id;
    return <div className="explorer-tree-row" style={{ paddingLeft: depth * 16 + 4 }}>
      {expandable ? <button className="explorer-expander" aria-label={`${item.title} ${expanded.has(item.id) ? '접기' : '펼치기'}`} aria-expanded={expanded.has(item.id)} onClick={() => toggle(item.id)}>{expanded.has(item.id) ? '−' : '+'}</button> : <span className="explorer-tree-spacer"/>}
      <button className={`explorer-node${active ? ' selected' : ''}`} onClick={() => open(item, expandable)} aria-expanded={expandable ? expanded.has(item.id) : undefined} title={item.title} aria-current={active ? 'page' : undefined}>
        <img src={item.id === 'root' ? folderIcon : item.icon || '/images/icon/file_lines.png'} alt=""/>
        <span>{item.title || '(제목 없음)'}</span>
      </button>
    </div>;
  }
  function branch(note, depth = 1, parents = new Set()) {
    if (parents.has(note.id)) return null;
    const children = notes.filter(child => child.parentId === note.id);
    const folder = children.length > 0;
    const nextParents = new Set([...parents, note.id]);
    return <div key={note.id}>
      {row({ ...note, folder }, depth, folder)}
      {folder && expanded.has(note.id) && <div className="explorer-branch">

        {children.map(child => branch(child, depth + 1, nextParents))}
      </div>}
    </div>;
  }
  async function closeWindow() {
    if (!creating.current && !deletingPage.current && await finishPending()) onClose();
  }
  async function exportPage(format) {
    if (!loaded || loading || selection.id === 'root' || exportInProgress.current) return;
    exportInProgress.current = true; setExporting(true); setMessage('문서를 내보내는 중…');
    try {
      await exportDocument(editor?.view.dom, selection.title, format);
      setMessage(`${format === 'png' ? '이미지' : 'PDF'} 파일을 다운로드했습니다.`);
    } catch (error) { setMessage(`내보내기 실패: ${error.message}`); }
    finally { exportInProgress.current = false; setExporting(false); }
  }
  return <AppWindow {...windowProps} title="메모장" icon="/images/icon/file_lines.png" className="document-window" width={860} height={570}
    maximized={maximized} onMaximizedChange={setMaximized} onClose={closeWindow}
    footer={<div className="explorer-status" role="status"><span>{message}</span><span>{notes.length}개 문서</span><span>{canEdit ? '편집 가능' : '읽기 전용'}</span></div>}>
    <DocumentMenuBar onHelp={onHelp} canExport={loaded && !loading && selection.id !== 'root'} exporting={exporting} onExport={exportPage}
      showIcons={canEdit} canChooseIcon={editable && selection.id !== 'root'} selectedIcon={selection.icon} onChooseIcon={changeIcon}
      maximized={maximized} onMaximize={() => setMaximized(true)} onRestore={() => setMaximized(false)} onMinimize={windowProps.onMinimize} onClose={closeWindow}/>
    <div className="explorer-toolbar">
      <div className="explorer-address" title={address}><img src={folderIcon} alt=""/><span>{address}</span></div>
      <button title={treeVisible ? '탐색 트리 숨기기' : '탐색 트리 보이기'} aria-label={treeVisible ? '탐색 트리 숨기기' : '탐색 트리 보이기'} aria-expanded={treeVisible} aria-controls="explorer-folder-tree" aria-pressed={treeVisible} onClick={() => setTreeVisible(value => !value)}>폴더</button>
      <button title="파일 목록 새로고침" aria-label="파일 목록 새로고침" disabled={loadingTree || leaving} onClick={async () => { if (await finishPending()) loadTree(); }}>↻</button>
      {canEdit && <button type="button" disabled={selection.id === 'root' || !editable} onClick={deleteCurrentPage}>페이지 삭제</button>}
    </div>
    <div className={`explorer-panes${treeVisible ? '' : ' tree-hidden'}`}>
      <aside id="explorer-folder-tree" className="explorer-tree" aria-label="폴더 및 파일 탐색" hidden={!treeVisible}>
        <div className="explorer-pane-heading">폴더</div>
        <div className="explorer-tree-scroll">
        {row({ id: 'root', title: '메모장', folder: true }, 0, true)}
        {expanded.has('root') && <>
          {loadingTree ? <p className="explorer-tree-message">불러오는 중…</p> : treeError ? <div className="explorer-tree-message" role="alert">{treeError}<button onClick={loadTree}>다시 시도</button></div> : roots.map(note => branch(note))}
          {!loadingTree && !treeError && !notes.length && <p className="explorer-tree-message">저장된 문서가 없습니다.</p>}
        </>}
        </div>
      </aside>
      <section className="explorer-editor-pane" aria-label="문서 편집기" onClick={event => { if (!deleteImage(event)) followChildLink(event); }} onKeyDown={event => { followChildLink(event); if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') event.preventDefault(); }}>
        <input ref={fileInput} type="file" multiple hidden aria-label="첨부 파일 선택" onChange={event => {
          const files = Array.from(event.target.files || []); event.target.value = '';
          if (fileTarget.current?.id === selection.id) setQueuedFiles(previous => previous === null ? null : [...previous, ...files]);
        }}/>
        <dialog ref={fileDialog} className="explorer-file-dialog" aria-labelledby="attachment-dialog-title" onCancel={() => setQueuedFiles(null)}>
          <h2 id="attachment-dialog-title">파일 첨부</h2>
          <button type="button" onClick={() => fileInput.current?.click()}>파일 선택</button>
          <ul>{(queuedFiles || []).map((file, index) => <li key={index}><span>{file.name} · {(file.size / 1024 ** 2).toFixed(2)} MB</span><button type="button" aria-label={`${file.name} 선택 해제`} onClick={() => setQueuedFiles(previous => previous.filter((_, i) => i !== index))}>제외</button></li>)}</ul>
          <p aria-live="polite">{queuedFiles?.length || 0}개 선택 · 합계 {(queuedBytes / 1024 ** 2).toFixed(2)} MB / 1024.00 MB</p>
          {queueOverLimit && <p role="alert">합계 1GB, 최대 100개까지 선택할 수 있습니다. 일부 파일을 제외하세요.</p>}
          <div className="explorer-file-actions"><button type="button" onClick={() => setQueuedFiles(null)}>취소</button><button type="button" disabled={!editable || !queuedFiles?.length || queueOverLimit} onClick={() => {
            const target = fileTarget.current;
            if (target?.id !== selection.id) return;
            const files = queuedFiles;
            setQueuedFiles(null);
            uploadFiles(files, target.range());
          }}>업로드</button></div>
        </dialog>
        <input ref={imageInput} type="file" accept="image/*" multiple hidden aria-label="이미지 파일 선택" onChange={event => {
          const files = Array.from(event.target.files || []); event.target.value = '';
          const target = imageTarget.current;
          if (target?.id === selection.id && files.length) uploadImages(files, target.range());
        }}/>
        <div className="explorer-pane-heading explorer-document-heading"><span>{selection.id === 'root' ? '문서 편집기' : `${selection.title}${dirty ? ' *' : ''}`}</span><span>{selection.id === 'root' ? '' : canEdit ? (sharedSelection ? '공동 편집' : '온라인 편집') : '읽기 전용'}</span></div>
        {selection.id === 'root' ? <div className="explorer-empty"><span className="explorer-empty-paper" aria-hidden="true">Aa</span><h2>폴더를 선택하세요</h2><p>왼쪽에서 폴더를 펼쳐 문서를 열 수 있습니다.</p><p>선택한 문서는 이곳에서 읽고 편집합니다.</p></div> : <>
          {canEdit && <DocumentEditorToolbar editor={editor} editable={editable}/>}
          {loading ? <p className="explorer-tree-message">문서를 불러오는 중…</p> : !loaded ? <div className="explorer-tree-message" role="alert">{message}<button onClick={() => open(selection)}>다시 시도</button></div> : <><div className="explorer-title-section"><input aria-label="문서 제목" placeholder="제목 없음" value={selection.title} readOnly={!editable} onChange={event => rename(event.target.value)}/></div><ExplorerNotes.Provider value={notes}><EditorContent className={`explorer-editor ${editable ? 'editable' : 'readonly'}`} editor={editor}/></ExplorerNotes.Provider><DocumentSlashMenu editor={editor} enabled={editable} onCreatePage={createChildPage} onInsertImage={chooseImage} onInsertFile={chooseFile}/></>}
        </>}
      </section>
    </div>
  </AppWindow>;
}
