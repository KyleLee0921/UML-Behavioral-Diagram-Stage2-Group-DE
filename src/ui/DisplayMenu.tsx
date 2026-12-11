import { useLayoutEffect, useRef } from 'react';
import type { ContextAction, ContextMenu } from '../editor/useDiagramInteraction';
import type { SubmachineDisplayMode } from '../types/graph';

const labels: Record<ContextAction, [string, string]> = {
  collapse: ['收合子機', 'Collapse Submachine'],
  fade: ['淡化內容', 'Fade Submachine'],
  hide: ['隱藏內容', 'Hide Submachine Contents'],
  restore: ['恢復正常顯示', 'Show Submachine Normally'],
  expand: ['展開子機', 'Expand Submachine'],
  'expand-full': ['展開子機', 'Expand Submachine'],
  compact: ['緊湊展開', 'Expand Compactly'],
  'open-window': ['在新視窗開啟', 'Open in New Window'],
};
const actions: Record<SubmachineDisplayMode, ContextAction[]> = {
  expanded: ['collapse', 'fade', 'hide', 'open-window'],
  faded: ['restore', 'collapse', 'open-window'],
  hidden: ['restore', 'collapse', 'open-window'],
  collapsed: ['expand', 'compact', 'open-window'],
  compact: ['expand-full', 'collapse', 'open-window'],
};

export function DisplayMenu({ menu, onAction, onClose }: {
  menu: ContextMenu; onAction: (action: ContextAction) => void; onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    const parent = element.parentElement!;
    const position = () => {
      element.style.left = Math.max(4, Math.min(menu.x, parent.clientWidth - element.offsetWidth - 5)) + 'px';
      element.style.top = Math.max(4, Math.min(menu.y, parent.clientHeight - element.offsetHeight - 5)) + 'px';
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(parent);
    element.querySelector('button')?.focus({ preventScroll: true });
    return () => observer.disconnect();
  }, [menu]);
  useLayoutEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [onClose]);
  return <div ref={ref} className="context-menu" role="menu" aria-label="Submachine Display"
    onKeyDown={event => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const items = Array.from(event.currentTarget.querySelectorAll('button'));
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
        (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next].focus();
    }}>
    <div className="context-menu-header">Submachine Display</div>
    {actions[menu.displayMode].map(action => (
      <button key={action} type="button" role="menuitem" aria-label={labels[action][1]}
        onClick={() => onAction(action)}>
        {labels[action][0]}<small>{labels[action][1]}</small>
      </button>
    ))}
  </div>;
}
