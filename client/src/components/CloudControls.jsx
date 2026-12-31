import { useLayoutEffect, useRef } from 'react';
import { mb, sortKeys } from './cloudFiles';

export function NameEditor({ item, onFinish }) {
  const input = useRef(null);
  const finished = useRef(false);
  useLayoutEffect(() => {
    const field = input.current;
    field.focus({ preventScroll: true });
    const dot = item.name.lastIndexOf('.');
    field.setSelectionRange(0, item.kind !== 'folder' && dot > 0 ? dot : item.name.length);
    field.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [item]);

  function finish(cancel) {
    if (finished.current) return;
    finished.current = true;
    onFinish(cancel ? '' : input.current.value.trim());
  }
  return <input className="cloud-edit" ref={input} aria-label={item.kind === 'folder' ? '폴더 이름' : '파일 이름'}
    defaultValue={item.name} maxLength={255} onClick={event => event.stopPropagation()}
    onContextMenu={event => event.stopPropagation()} onBlur={() => finish(false)}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        finish(event.key === 'Escape');
      }
    }}/>;
}

export function CloudColumns({ sort, setSort, setWidths }) {
  const row = useRef(null);
  const drag = useRef(null);
  function measure() {
    return Array.from(row.current.children, cell => cell.getBoundingClientRect().width);
  }
  function resize(widths, index, delta) {
    const next = [...widths];
    next[index] = Math.max(54, widths[index] + delta);
    setWidths(next);
  }

  return <div className="cloud-columns" ref={row}>
    {Object.entries(sortKeys).map(([key, label], index) => <div key={key} className="cloud-column">
      <button onClick={() => setSort({ key, descending: sort.key === key && !sort.descending })}>
        {label}{sort.key === key && (sort.descending ? ' ▾' : ' ▴')}
      </button>
      <span className="cloud-grip" role="separator" aria-orientation="vertical" aria-label={label + ' 열 너비'} tabIndex={0}
        onPointerDown={event => {
          if (event.button !== 0) return;
          event.preventDefault();
          drag.current = { x: event.clientX, widths: measure() };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          if (drag.current && event.currentTarget.hasPointerCapture(event.pointerId))
            resize(drag.current.widths, index, event.clientX - drag.current.x);
        }}
        onLostPointerCapture={() => { drag.current = null; }}
        onClick={event => event.stopPropagation()}
        onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
          event.preventDefault();
          resize(measure(), index, event.key === 'ArrowLeft' ? -10 : 10);
        }}/>
    </div>)}
  </div>;
}

export function CloudStatus({ data, busy, progress, folders, files }) {
  let ratio = data ? Math.min(1, data.used / data.limit) : 0;
  let label = busy || (data && (folders + '개 폴더, ' + files + '개 파일 (' + mb(data.used) + 'MB / ' + mb(data.limit) + 'MB)'));
  if (progress) {
    const { loaded, total, count, index, complete, name } = progress;
    ratio = total ? loaded / total : (complete ? index : index - 1) / count;
    label = '업로드 ' + Math.floor(ratio * 100) + '% (' + index + '/' + count + ') ' + name;
    if (loaded === total && !complete) label += ' · 저장 중…';
  }
  return <div className="cloud-status" role="status" style={{ '--used': ratio ? 'max(1px, ' + ratio * 100 + '%)' : '0%' }}>
    <div className="cloud-caption">{label}</div>
  </div>;
}
