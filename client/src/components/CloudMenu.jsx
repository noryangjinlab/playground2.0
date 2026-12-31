import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

function Popup({ items, point, close, back }) {
  const element = useRef(null);
  const [open, setOpen] = useState(null);

  useLayoutEffect(() => {
    const menu = element.current;
    const { width, height } = menu.getBoundingClientRect();
    const x = point.x + width > window.innerWidth && point.flip !== undefined ? point.flip - width : point.x;
    menu.style.left = Math.max(0, Math.min(x, window.innerWidth - width - 4)) + 'px';
    menu.style.top = Math.max(0, Math.min(point.y, window.innerHeight - height - 4)) + 'px';
    if (point.focus) menu.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  }, [point]);

  function show(item, button, focus = false) {
    if (item.disabled || !item.items) return setOpen(null);
    const rect = button.getBoundingClientRect();
    setOpen({ label: item.label, button, point: { x: rect.right, flip: rect.left, y: rect.top - 3, focus } });
  }

  function navigate(event) {
    event.stopPropagation();
    const all = Array.from(element.current.querySelectorAll(':scope > div > button'));
    const buttons = all.filter(button => !button.disabled);
    const index = buttons.indexOf(event.target);
    const current = items[all.indexOf(event.target)];
    if (event.key === 'ArrowRight' && current?.items) show(current, event.target, true);
    else if (event.key === 'ArrowLeft' && back) back();
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      setOpen(null);
      buttons[(index + buttons.length + direction) % buttons.length].focus();
    } else if (event.key === 'Escape' || event.key === 'Tab') close();
    else return;
    event.preventDefault();
  }

  return <div className="explorer-menu-popup cloud-popup" role="menu" ref={element} onKeyDown={navigate}>
    {items.map(item => <div key={item.label}>
      {item.separator && <div className="explorer-menu-separator"/>}
      <button type="button" disabled={item.disabled} role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked}
        aria-haspopup={item.items ? 'menu' : undefined} aria-expanded={item.items ? open?.label === item.label : undefined}
        onMouseEnter={event => show(item, event.currentTarget)}
        onClick={event => {
          if (item.items) show(item, event.currentTarget, true);
          else { close(); item.action(); }
        }}>
        <span aria-hidden="true">{item.checked ? '✓' : item.icon}</span>{item.label}{item.items && <b aria-hidden="true">▸</b>}
      </button>
      {open?.label === item.label && <Popup items={item.items} point={open.point} close={close}
        back={() => { open.button.focus(); setOpen(null); }}/>}
    </div>)}
  </div>;
}

export default function CloudMenu({ point, items, onClose }) {
  const wrapper = useRef(null);
  useEffect(() => {
    const dismiss = event => { if (!wrapper.current?.contains(event.target)) onClose(); };
    window.addEventListener('pointerdown', dismiss, true);
    window.addEventListener('resize', onClose);
    window.addEventListener('blur', onClose);
    document.addEventListener('scroll', dismiss, true);
    return () => {
      window.removeEventListener('pointerdown', dismiss, true);
      window.removeEventListener('resize', onClose);
      window.removeEventListener('blur', onClose);
      document.removeEventListener('scroll', dismiss, true);
    };
  }, [onClose]);
  return createPortal(<div ref={wrapper} onContextMenu={event => event.preventDefault()}>
    <Popup point={point} items={items} close={onClose}/>
  </div>, document.body);
}
