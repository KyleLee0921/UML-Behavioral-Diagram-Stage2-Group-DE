import { useLayoutEffect, useRef } from 'react';
import type { ContextAction, ContextMenu } from '../editor/useDiagramInteraction';
import type { SubmachineDisplayMode } from '../types/graph';

const labels: Record<ContextAction, string> = {
  collapse: 'Collapse Submachine',
  fade: 'Fade Submachine',
  hide: 'Hide Submachine Contents',
  restore: 'Show Submachine Normally',
  expand: 'Expand Submachine',
  'expand-full': 'Expand Submachine',
  compact: 'Expand Compactly',
  'open-window': 'Open in New Window',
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
      <button key={action} type="button" role="menuitem"
        onClick={() => onAction(action)}>
        {labels[action]}
      </button>
    ))}
  </div>;
}
