/** The UML layers, SVG export and inspector, checked as static markup (no DOM). */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { CanvasHandlers } from '../../src/editor/DiagramCanvas';
import { backend } from '../../src/editor/backend';
import { diagramBounds, exportSvg } from '../../src/editor/exportSvg';
import { drawEdges } from '../../src/editor/geometry';
import { compositeNameBox, drawnBoxes, UmlDiagram } from '../../src/editor/UmlShapes';
import { computeNodeLabelBox } from '../../src/editor/umlGeometry';
import type { PseudostateKind, StateMachineDocument, StateNode } from '../../src/types/graph';
import { DiagnosticsPanel } from '../../src/ui/DiagnosticsPanel';
import { diagnosticTarget } from '../../src/ui/diagnosticTarget';
import { Inspector } from '../../src/ui/Inspector';

const pseudo = (kind: PseudostateKind, x: number, regionId: string | null = null): StateNode => ({
  id: kind,
  umlKind: 'pseudostate',
  pseudostateKind: kind,
  x,
  y: 400,
  width: 24,
  height: 24,
  regionId,
});

const KINDS: PseudostateKind[] = [
  'initial',
  'choice',
  'junction',
  'fork',
  'join',
  'shallowHistory',
  'deepHistory',
  'entryPoint',
  'exitPoint',
  'terminate',
];

function umlDoc(): StateMachineDocument {
  return {
    schemaVersion: '1.1',
    layoutApplied: true,
    nodes: [
      {
        id: 'busy',
        label: 'Busy',
        umlKind: 'state',
        x: 40,
        y: 60,
        width: 180,
        height: 110,
        regionId: 'first',
        behaviors: { entry: ['start'], exit: ['stop'] },
        internalTransitions: [{ id: 't1', triggers: ['tick'], guard: 'on', effect: 'count' }],
      },
      {
        id: 'sub',
        label: 'Pay',
        umlKind: 'submachine',
        submachine: { id: 'payment', displayName: 'Payment' },
        x: 40,
        y: 220,
        width: 140,
        height: 50,
        regionId: 'second',
      },
      { id: 'done', umlKind: 'final', label: 'Done', x: 500, y: 60, width: 24, height: 24, regionId: null },
      ...KINDS.map((kind, index) => pseudo(kind, index * 60)),
    ],
    edges: [
      {
        id: 'go',
        source: 'busy',
        target: 'done',
        triggers: ['go'],
        guard: 'ready',
        effect: 'log',
        waypoints: [],
      },
    ],
    regions: [
      {
        id: 'op',
        label: 'Operating',
        role: 'composite',
        parentId: null,
        x: 0,
        y: 0,
        width: 300,
        height: 300,
        collapsed: false,
        behaviors: { do: ['monitor'] },
      },
      { id: 'first', parentId: 'op', role: 'orthogonal-region', x: 12, y: 40, width: 276, height: 150, collapsed: false },
      {
        id: 'second',
        label: 'Billing',
        parentId: 'op',
        role: 'orthogonal-region',
        x: 12,
        y: 190,
        width: 276,
        height: 100,
        collapsed: false,
        separatorSegments: [
          [{ x: 0, y: 190 }, { x: 115, y: 190 }],
          [{ x: 185, y: 190 }, { x: 300, y: 190 }],
        ],
      },
    ],
  };
}

const draw = (doc: StateMachineDocument) => {
  const graph = backend.projectVisibleGraph(doc);
  return renderToStaticMarkup(
    <svg>
      <UmlDiagram graph={graph} edges={drawEdges(graph)} />
    </svg>,
  );
};

describe('UML layers', () => {
  const html = draw(umlDoc());

  it('stacks the seven layers in the order Group N draws them', () => {
    expect([...html.matchAll(/data-layer="([^"]+)"/g)].map((match) => match[1])).toEqual([
      'containers',
      'regions',
      'edges',
      'symbols',
      'node-labels',
      'region-labels',
      'edge-labels',
    ]);
  });

  it('has a symbol for every pseudostate kind, the final state and the submachine', () => {
    for (const kind of [...KINDS, 'final', 'submachine']) expect(html).toContain(`data-kind="${kind}"`);
    expect(html).toContain('>H</text>');
    expect(html).toContain('>H*</text>');
    expect(html).toContain('>Pay: Payment</tspan>');
  });

  it('writes behaviors and internal transitions into compartments', () => {
    for (const line of ['entry / start', 'exit / stop', 'tick [on] / count', 'do / monitor']) {
      expect(html).toContain(`>${line}</tspan>`);
    }
  });

  it('puts internal transitions under their own rule, in the gap the sizes reserve', () => {
    // 'busy' (y 60) has a title and two behavior lines, so its rules are at y 88 and 122.
    expect(html).toContain('<tspan x="48" y="115">exit / stop</tspan>');
    expect(html).toContain('<tspan x="48" y="136">tick [on] / count</tspan>');
  });

  it('names trigger, guard and effect in the hover text of a transition', () => {
    const graph = backend.projectVisibleGraph(umlDoc());
    const interaction = { handlers: {} as CanvasHandlers, viewportScale: 1 };
    const editor = renderToStaticMarkup(
      <svg>
        <UmlDiagram graph={graph} edges={drawEdges(graph)} interaction={interaction} />
      </svg>,
    );
    expect(editor).toContain('<title>busy → done：go [ready] / log</title>');
  });

  it('draws a composite solid, its parallel regions as a dashed named separator', () => {
    expect(html).toContain('>Operating</tspan>');
    expect(html).toContain('>Billing</tspan>');
    expect(html.match(/stroke-dasharray="6 5"/g)).toHaveLength(2);
    expect(html).not.toContain('stroke-dasharray="6 4"');
  });

  it('labels a transition "trigger [guard] / effect" and ends it with an open arrow', () => {
    expect(html).toContain('>go [ready] / log</tspan>');
    expect(html).toContain('marker-end="url(#arrow)"');
  });

  it('hides the name of an anonymous state', () => {
    const doc = umlDoc();
    doc.nodes[0].anonymous = true;
    expect(draw(doc)).not.toContain('>Busy</tspan>');
  });

  it('moves a composite name aside when an entry point sits where it would be written', () => {
    const doc = umlDoc();
    // On the top border, at the middle of 'op' (x 0..300), where a top-down layout puts it.
    doc.nodes.push({ ...pseudo('entryPoint', 138, 'op'), id: 'in', y: -12 });
    const graph = backend.projectVisibleGraph(doc);
    const composite = graph.regions.find((region) => region.id === 'op')!;
    const centred = compositeNameBox(composite, [])!;
    const moved = compositeNameBox(composite, graph.nodes)!;
    expect(centred.x + centred.width / 2).toBe(150);
    expect(moved.x + moved.width <= 138 || moved.x >= 162).toBe(true);
    expect(moved.x).toBeGreaterThanOrEqual(composite.x);
    expect(moved.x + moved.width).toBeLessThanOrEqual(composite.x + composite.width);
    expect(moved.y).toBe(centred.y);
  });
});

describe('drawnBoxes', () => {
  it('counts a name that sticks out of its symbol, so fitting the view does not cut it off', () => {
    const doc = umlDoc();
    doc.nodes.push({ ...pseudo('choice', 700), id: 'long', label: '檢查設備狀態並選擇下一個處理流程' });
    const graph = backend.projectVisibleGraph(doc);
    const name = computeNodeLabelBox(graph.nodes.find((node) => node.id === 'long')!)!;
    expect(name.x + name.width).toBeGreaterThan(724);
    expect(Math.max(...drawnBoxes(graph).map((box) => box.x + box.width))).toBe(name.x + name.width);
  });
});

describe('exportSvg', () => {
  const svg = exportSvg(backend.projectVisibleGraph(umlDoc()));

  it('is a standalone file with its own arrow heads and no editor-only parts', () => {
    expect(svg).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>\n<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
    expect(svg).toContain('<marker id="arrow"');
    expect(svg).toContain('<path d="M1,1 L9,4.5 L1,8" fill="none"');
    expect(svg).not.toContain('edge-hit');
    expect(svg).not.toContain('pointer-events="all"');
    expect(svg).not.toContain('class="waypoint"');
  });

  it('sizes the page around everything, with the labels that stick out', () => {
    const doc = umlDoc();
    const graph = backend.projectVisibleGraph(doc);
    const bounds = diagramBounds(graph);
    // The final state's name is written below its circle.
    expect(bounds.y + bounds.height).toBeGreaterThanOrEqual(424);
    const [x, y, width, height] = /viewBox="([^"]+)"/.exec(svg)![1].split(' ').map(Number);
    expect(x).toBeLessThan(bounds.x);
    expect(y).toBeLessThan(bounds.y);
    expect(x + width).toBeGreaterThan(bounds.x + bounds.width);
    expect(y + height).toBeGreaterThan(bounds.y + bounds.height);
  });

  it('escapes markup in names and drops characters XML cannot hold', () => {
    const doc = umlDoc();
    doc.nodes[0].label = 'a<b & "c"\u0001';
    const file = exportSvg(backend.projectVisibleGraph(doc));
    expect(file).toContain('a&lt;b &amp; &quot;c&quot;</tspan>');
    expect(file).not.toContain('\u0001');
  });
});

describe('Inspector', () => {
  const inspect = (type: 'node' | 'edge' | 'region', id: string) =>
    renderToStaticMarkup(
      <Inspector
        doc={umlDoc()}
        selection={type === 'edge' ? { type, id, waypoint: null } : { type, id }}
        direction="LR"
        onChange={() => {}}
        onToggleCollapse={() => {}}
      />,
    );

  it('offers behaviors for a state but not for a pseudostate', () => {
    expect(inspect('node', 'busy')).toContain('Behaviors');
    expect(inspect('node', 'busy')).toContain('value="tick"');
    expect(inspect('node', 'choice')).not.toContain('Behaviors');
  });

  it('shows trigger, guard and effect of a transition', () => {
    const html = inspect('edge', 'go');
    for (const value of ['go', 'ready', 'log']) expect(html).toContain(`value="${value}"`);
  });

  it('keeps a state with parallel regions a composite state', () => {
    const doc = umlDoc();
    doc.regions.push({ id: 'outer', parentId: null, x: -20, y: -20, width: 340, height: 340, collapsed: false });
    doc.regions[0].parentId = 'outer';
    const html = renderToStaticMarkup(
      <Inspector
        doc={doc}
        selection={{ type: 'region', id: 'op' }}
        direction="LR"
        onChange={() => {}}
        onToggleCollapse={() => {}}
      />,
    );
    expect(html).toContain('>Composite State</option>');
    expect(html).not.toContain('>Ordinary Region</option>');
    expect(html).not.toContain('>Orthogonal Region</option>');
  });

  it('shows an imported top-level parallel region as what it is', () => {
    const doc = umlDoc();
    doc.regions[1].parentId = null;
    const html = renderToStaticMarkup(
      <Inspector
        doc={doc}
        selection={{ type: 'region', id: 'first' }}
        direction="LR"
        onChange={() => {}}
        onToggleCollapse={() => {}}
      />,
    );
    expect(html).toContain('<option value="orthogonal-region" selected="">Orthogonal Region</option>');
  });

  it('offers to delete what is selected', () => {
    const html = renderToStaticMarkup(
      <Inspector
        doc={umlDoc()}
        selection={{ type: 'node', id: 'busy' }}
        direction="LR"
        onChange={() => {}}
        onToggleCollapse={() => {}}
        onDelete={() => {}}
      />,
    );
    expect(html).toContain('Delete state');
    expect(inspect('node', 'busy')).not.toContain('Delete state');
  });

  it('can add a parallel region to a composite, but not to a parallel region', () => {
    expect(inspect('region', 'op')).toContain('Add orthogonal region');
    expect(inspect('region', 'first')).not.toContain('Add orthogonal region');
  });
});

describe('DiagnosticsPanel', () => {
  const panel = (doc: StateMachineDocument) => renderToStaticMarkup(<DiagnosticsPanel doc={doc} onSelect={() => {}} />);

  it('reports a broken rule with the element it is about', () => {
    const doc = umlDoc();
    doc.edges.push({ id: 'bad', source: 'done', target: 'busy', waypoints: [] });
    const html = panel(doc);
    expect(html).toContain('Final states cannot have outgoing transitions.');
    expect(html).toContain('>Node done</span>');
  });

  it('picks the transition a warning is about, even when a state shares its id', () => {
    const box = { width: 120, height: 50, regionId: null };
    const doc = backend.loadSavedDocument({
      schemaVersion: '1.1',
      layoutApplied: true,
      nodes: [
        { id: 'start', umlKind: 'pseudostate', pseudostateKind: 'initial', x: 0, y: 0, ...box },
        { id: 'duplicate', label: 'Bystander', x: 0, y: 100, ...box },
        { id: 'next', label: 'Next', x: 200, y: 0, ...box },
      ],
      edges: [{ id: 'duplicate', source: 'start', target: 'next', triggers: ['go'], waypoints: [] }],
      regions: [],
    });
    const [issue] = backend.validateUmlDocument(doc);
    expect(issue.elementId).toBe('duplicate');
    expect(diagnosticTarget(doc, issue)).toEqual({ type: 'edge', id: 'duplicate', waypoint: null });
    expect(panel(doc)).toContain('>Transition duplicate</span>');
    // A rule about the state itself still means the state.
    expect(diagnosticTarget(doc, { ...issue, code: 'uml-final-outgoing' })).toEqual({ type: 'node', id: 'duplicate' });
  });

  it('says so when there is nothing to report', () => {
    expect(panel({ schemaVersion: '1.1', layoutApplied: true, nodes: [], edges: [], regions: [] })).toContain(
      'No issues found',
    );
  });
});
