import { useMemo } from 'react';
import type { DiagramViewState, RegionNode, StateMachineDocument, SubmachineDisplayMode, VisibleGraph } from '../types/graph';

interface Props {
  doc: StateMachineDocument;
  graph: VisibleGraph;
  focus?: string;
  onFocus: (id?: string) => void;
  onOpen: (id: string) => void;
  onRestore: (view: DiagramViewState) => void;
}
const modeNames: Record<SubmachineDisplayMode, string> = {
  collapsed: 'Collapsed', compact: 'Compact', expanded: 'Expanded', hidden: 'Hidden', faded: 'Faded',
};

function outline(regions: RegionNode[]) {
  const children = new Map<string | null, RegionNode[]>();
  for (const region of regions) {
    const list = children.get(region.parentId) ?? [];
    list.push(region);
    children.set(region.parentId, list);
  }
  const rows: { region: RegionNode; level: number }[] = [];
  function visit(parent: string | null, level: number) {
    for (const region of children.get(parent) ?? []) {
      if (region.role === 'orthogonal-region') {
        visit(region.id, level);
      } else {
        rows.push({ region, level });
        visit(region.id, level + 1);
      }
    }
  }
  visit(null, 0);
  return rows;
}

export function Hierarchy({ doc, graph, focus, onFocus, onOpen, onRestore }: Props) {
  const rows = useMemo(() => outline(doc.regions), [doc.regions]);
  const modes = new Map([...graph.regions, ...graph.nodes].map(item => [item.id, item.displayMode]));
  const views = Object.entries(doc.presentation?.views ?? {});
  return <section className="panel-card hierarchy" aria-label="Hierarchy">
    <h2>Hierarchy <span>{rows.length} submachines</span></h2>
    <button className="root-row" aria-current={!focus} onClick={() => onFocus()}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        <rect x="5.5" y="1" width="5" height="4" rx="1"/><path d="M8 5v3M3 11V8h10v3"/>
        <rect x="1" y="11" width="4" height="4" rx="1"/><rect x="11" y="11" width="4" height="4" rx="1"/>
      </svg>Full State Machine
    </button>
    {rows.map(({ region, level }) => {
      const name = region.label ?? region.id;
      const mode = modes.get(region.id);
      return <div key={region.id} className="tree-row" aria-current={focus === region.id}>
        <button className="tree-focus" style={{ paddingLeft: 15 + Math.min(level, 5) * 13 }} title={`View ${name}`}
          onClick={() => onFocus(region.id)}>
          <span>{name}</span><small>{focus === region.id ? 'Current' : mode ? modeNames[mode] : ''}</small>
        </button>
        <button className="new-window" aria-label={`Open in New Window ${name}`} title="Open in New Window" onClick={() => onOpen(region.id)}>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M9 2h5v5M14 2L7 9M6 3H2v11h11v-4"/>
          </svg>
        </button>
      </div>;
    })}
    {views.length > 0 && <select aria-label="Restore a saved view" value="" onChange={event => {
      const view = doc.presentation?.views[event.target.value];
      if (view) onRestore(view);
    }}>
      <option disabled value="">Restore a saved view…</option>
      {views.map(([id, view], index) => <option key={id} value={id}>
        {index + 1}. {doc.regions.find(r => r.id === view.focusedSubmachineId)?.label ?? view.focusedSubmachineId ?? 'Full State Machine'} · {Math.round(view.viewport.scale * 100)}%
      </option>)}
    </select>}
  </section>;
}
