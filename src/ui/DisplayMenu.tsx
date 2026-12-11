import type { SubmachineDisplayMode } from '../types/graph';
import type { ContextAction, ContextMenu } from '../editor/useDiagramInteraction';

const MENU_ITEMS: Record<SubmachineDisplayMode, Array<[ContextAction, string]>> = {
  expanded: [
    ['collapse', 'Collapse Submachine'],
    ['fade', 'Fade Submachine'],
    ['hide', 'Hide Submachine Contents'],
    ['open-window', 'Open in New Window'],
  ],
  faded: [
    ['restore', 'Show Submachine Normally'],
    ['collapse', 'Collapse Submachine'],
    ['open-window', 'Open in New Window'],
  ],
  hidden: [
    ['restore', 'Show Submachine Normally'],
    ['collapse', 'Collapse Submachine'],
    ['open-window', 'Open in New Window'],
  ],
  collapsed: [
    ['expand', 'Expand Submachine'],
    ['compact', 'Expand Compactly'],
    ['open-window', 'Open in New Window'],
  ],
  compact: [
    ['expand-full', 'Expand Submachine'],
    ['collapse', 'Collapse Submachine'],
    ['open-window', 'Open in New Window'],
  ],
};

export interface DisplayMenuProps {
  menu: ContextMenu;
  onAction: (action: ContextAction) => void;
}

export function DisplayMenu({ menu, onAction }: DisplayMenuProps) {
  const items = MENU_ITEMS[menu.displayMode] ?? MENU_ITEMS.expanded;
  return (
    <div
      className="context-menu"
      role="menu"
      aria-label="Submachine Display"
      style={{ left: menu.x, top: menu.y }}
    >
      <div className="context-menu-header">Submachine Display</div>
      {items.map(([action, label]) => (
        <button key={action} type="button" role="menuitem" onClick={() => onAction(action)}>
          {label}
        </button>
      ))}
    </div>
  );
}
