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
  return (bytes / 1024 ** 2).toLocaleString('ko-KR', { maximumFractionDigits: 1 });
}

// Capture file handles while the drop event still owns its data store.
export function droppedEntries(transfer) {
  const items = Array.from(transfer.items || []).filter(item => item.kind === 'file');
  if (!items.length) return Array.from(transfer.files);
  return items.map(item => item.webkitGetAsEntry?.() || item.getAsFile()).filter(Boolean);
}

// Read metadata before uploading so nested drops share one byte total.
export async function uploadEntries(entries, parentId, upload, mkdir, signal, onProgress = () => {}) {
  const tasks = [];
  let total = 0, count = 0;
  async function collect(items, parent) {
    for (const entry of items) {
      signal.throwIfAborted();
      if (entry.isDirectory) {
        const folder = { name: entry.name, parent };
        tasks.push(folder);
        const reader = entry.createReader();
        while (true) {
          const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
          if (!batch.length) break;
          await collect(batch, folder);
        }
      } else {
        const file = entry.isFile ? await new Promise((resolve, reject) => entry.file(resolve, reject)) : entry;
        tasks.push({ file, parent });
        total += file.size ?? 0;
        count++;
      }
    }
  }
  await collect(entries, { id: parentId });
  let sent = 0, index = 0;
  for (const task of tasks) {
    signal.throwIfAborted();
    if (!task.file) {
      task.id = (await mkdir(task.name, task.parent.id)).id;
      continue;
    }
    const { file } = task;
    index++;
    const report = loaded => onProgress({ name: file.name, index, count, loaded: sent + loaded, total });
    report(0);
    await upload(file, task.parent.id, report);
    sent += file.size ?? 0;
    onProgress({ name: file.name, index, count, loaded: sent, total, complete: true });
  }
}

export function defaultName(entries, isFolder) {
  const names = new Set(entries.map(item => item.name));
  const base = isFolder ? '새 폴더' : '새 텍스트 문서';
  const ext = isFolder ? '' : '.txt';
  let name = base + ext;
  for (let number = 2; names.has(name); number++) name = base + ' (' + number + ')' + ext;
  return name;
}