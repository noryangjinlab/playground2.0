import * as Y from 'yjs';
import { Extension } from '@tiptap/core';
import {
  absolutePositionToRelativePosition, relativePositionToAbsolutePosition, initProseMirrorDoc,
  undo, redo, ySyncPlugin, ySyncPluginKey, yUndoPlugin, yUndoPluginKey,
} from '@tiptap/y-tiptap';
import { fetchApi } from '../../api';

const remote = Symbol('server changes');
const decode = value => Uint8Array.from(atob(value), character => character.charCodeAt(0));
function encode(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

export function connectSharedDocument(editor, data, onChange) {
  const ydoc = new Y.Doc();
  Y.applyUpdate(ydoc, decode(data.state), remote);
  const body = ydoc.getXmlFragment('body');
  const { doc, mapping } = initProseMirrorDoc(body, editor.schema);
  editor.commands.setContent(doc.toJSON(), { emitUpdate: false });
  editor.registerPlugin(ySyncPlugin(body, { mapping }));
  editor.registerPlugin(yUndoPlugin());

  const url = `/lab/${encodeURIComponent(data.id)}`;
  let revision = data.revision;
  let updates = [];
  let metadata = {};
  let saving = false;
  let generation = 0;
  let disposed = false;
  const collectUpdate = (update, origin) => {
    if (origin === remote) return;
    updates.push(update);
    onChange();
  };
  ydoc.on('update', collectUpdate);

  return {
    changeMetadata(patch) { Object.assign(metadata, patch); onChange(); },
    async save() {
      if (!updates.length && !Object.keys(metadata).length) return;
      const sentUpdates = updates;
      const sentMetadata = metadata;
      updates = [];
      metadata = {};
      saving = true;
      try {
        const update = sentUpdates.length ? encode(Y.mergeUpdates(sentUpdates)) : undefined;
        await fetchApi(`/lab/collaboration/${encodeURIComponent(data.id)}`, {
          method: 'POST', body: JSON.stringify({ ...sentMetadata, update }),
        });
        generation++;
      } catch (error) {
        updates = [...sentUpdates, ...updates];
        metadata = { ...sentMetadata, ...metadata };
        throw error;
      } finally {
        saving = false;
      }
    },
    async pull(signal) {
      const start = generation;
      const next = await fetchApi(`${url}?revision=${encodeURIComponent(revision)}`, { signal, cache: 'no-store' });
      if (!next || disposed || signal.aborted || start !== generation || editor.view.composing) return null;
      Y.applyUpdate(ydoc, decode(next.state), remote);
      // Keep polling this revision until any local title or icon changes have been acknowledged.
      if (saving || Object.keys(metadata).length) return null;
      revision = next.revision;
      return next;
    },
    disconnect() {
      disposed = true;
      ydoc.off('update', collectUpdate);
      if (!editor.isDestroyed) {
        editor.unregisterPlugin(yUndoPluginKey);
        editor.unregisterPlugin(ySyncPluginKey);
      }
      ydoc.destroy();
    },
  };
}

export function rememberRange(editor, range) {
  const binding = ySyncPluginKey.getState(editor.state)?.binding;
  if (!binding) return () => range;
  const from = absolutePositionToRelativePosition(typeof range === 'number' ? range : range.from, binding.type, binding.mapping);
  const to = typeof range === 'number' ? from : absolutePositionToRelativePosition(range.to, binding.type, binding.mapping);
  return () => {
    const start = relativePositionToAbsolutePosition(binding.doc, binding.type, from, binding.mapping);
    const end = relativePositionToAbsolutePosition(binding.doc, binding.type, to, binding.mapping);
    return start === null || end === null ? editor.state.selection.to : { from: start, to: Math.max(start, end) };
  };
}

export const sharedUndoManager = editor => editor && yUndoPluginKey.getState(editor.state)?.undoManager;

export const SharedHistory = Extension.create({
  name: 'sharedHistory',
  priority: 1000,
  addKeyboardShortcuts() {
    const run = action => () => {
      if (!this.editor.isEditable || !sharedUndoManager(this.editor)) return false;
      action(this.editor.state);
      return true;
    };
    return { 'Mod-z': run(undo), 'Shift-Mod-z': run(redo), 'Mod-y': run(redo) };
  },
});

export function runEditorHistory(editor, direction) {
  if (!sharedUndoManager(editor)) return editor.chain().focus()[direction]().run();
  editor.commands.focus();
  return (direction === 'undo' ? undo : redo)(editor.state);
}
