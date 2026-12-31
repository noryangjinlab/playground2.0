export const views = { icons: '큰 아이콘', list: '목록', details: '자세히' };
export const sortKeys = { name: '이름', size: '크기', type: '종류', time: '등록 날짜' };
const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });

export function fileType(item) {
  if (item.kind === 'folder') return '파일 폴더';
  const dot = item.name.lastIndexOf('.');
  return dot > 0 && dot < item.name.length - 1 ? item.name.slice(dot + 1).toUpperCase() + ' 파일' : '파일';
}

export function sortedEntries(items, sort) {
  return [...items].sort((a, b) => {
    if ((a.kind === 'folder') !== (b.kind === 'folder')) return a.kind === 'folder' ? -1 : 1;
    let delta = 0;
    if (sort.key === 'size') delta = (a.size ?? 0) - (b.size ?? 0);
    if (sort.key === 'time') delta = a.time - b.time;
    if (sort.key === 'type') delta = collator.compare(fileType(a), fileType(b));
    return (delta || collator.compare(a.name, b.name)) * (sort.descending ? -1 : 1);
  });
}

export function mb(bytes) {
  if (bytes > 0 && bytes < 0.05 * 1024 ** 2) return '<0.1';
  return String(Number((bytes / 1024 ** 2).toFixed(1)));
}

// Capture file handles while the drop event still owns its data store.
export function droppedEntries(transfer) {
  const items = Array.from(transfer.items || []).filter(item => item.kind === 'file');
  if (!items.length) return Array.from(transfer.files);
  return items.map(item => item.webkitGetAsEntry?.() || item.getAsFile()).filter(Boolean);
}

export async function uploadEntries(entries, parentId, upload, mkdir, signal) {
  for (const entry of entries) {
    signal.throwIfAborted();
    if (entry.isDirectory) {
      const folder = await mkdir(entry.name, parentId);
      const reader = entry.createReader();
      // Directory readers can return more than one batch.
      while (true) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        await uploadEntries(batch, folder.id, upload, mkdir, signal);
      }
    } else {
      const file = entry.isFile ? await new Promise((resolve, reject) => entry.file(resolve, reject)) : entry;
      await upload(file, parentId);
    }
  }
}
