import { describe, expect, it } from 'vitest';
import { backend } from '../../src/editor/backend';
import {
  addOrthogonalRegion,
  countContents,
  createComposite,
  createState,
  createTransition,
  createVertex,
  deleteElement,
  dragNode,
  expandTo,
  insertAt,
  removeAt,
  replaceAt,
  updateEdge,
  updateNode,
  updateRegion,
} from '../../src/editor/editorActions';
import { boxCenter, drawEdges } from '../../src/editor/geometry';
import { boxesOverlap, computeLabelSize, computeRegionLabelBox } from '../../src/editor/umlGeometry';
import { showBox } from '../../src/editor/useDiagramInteraction';
import type { StateMachineDocument } from '../../src/types/graph';
import { sampleDoc } from './sampleDoc';

const node = (doc: StateMachineDocument, id: string) => doc.nodes.find((item) => item.id === id)!;
const edge = (doc: StateMachineDocument, id: string) => doc.edges.find((item) => item.id === id)!;

describe('createState', () => {
  it('centers the state on the click, inside the region it was dropped into', () => {
    const { doc, id } = createState(sampleDoc(), { x: 400, y: 160 });
    expect(node(doc, id)).toMatchObject({ x: 340, y: 135, regionId: 'work', isUserCreated: true });
  });

  it('stays top-level outside every region and never reuses an id', () => {
    const first = createState(sampleDoc(), { x: 60, y: 300 });
    const second = createState(first.doc, { x: 60, y: 400 });
    expect(node(second.doc, first.id).regionId).toBeNull();
    expect(second.id).not.toBe(first.id);
  });
});

describe('createTransition', () => {
  it('draws the first link between two states straight', () => {
    const { doc, id } = createTransition({ ...sampleDoc(), edges: [] }, 'idle', 'load');
    expect(edge(doc, id)).toMatchObject({ source: 'idle', target: 'load', waypoints: [], isUserCreated: true });
  });

  it('bends a reverse link so it does not hide behind the original', () => {
    const { doc, id } = createTransition(sampleDoc(), 'load', 'idle');
    const [bend] = edge(doc, id).waypoints;
    expect(bend.y).not.toBe(boxCenter(node(doc, 'idle')).y);
  });

  it('starts a self-loop as a loop above its state', () => {
    const { doc, id } = createTransition(sampleDoc(), 'load', 'load');
    const { waypoints } = edge(doc, id);
    expect(waypoints).toHaveLength(2);
    expect(waypoints.every((point) => point.y < node(doc, 'load').y)).toBe(true);
  });
});

describe('dragNode', () => {
  it('moves only that state and its own self-loop: no re-layout', () => {
    const before = sampleDoc();
    const after = dragNode(before, 'idle', 10, 130);
    expect(node(after, 'idle')).toMatchObject({ x: 10, y: 130 });
    expect(node(after, 'load')).toEqual(node(before, 'load'));
    expect(node(after, 'save')).toEqual(node(before, 'save'));
    expect(edge(after, 'loop').waypoints).toEqual([
      { x: 34, y: 94 },
      { x: 106, y: 94 },
    ]);
    expect(edge(after, 'leave')).toEqual(edge(before, 'leave'));
  });

  it('grows the enclosing region around a state dragged past its border', () => {
    const after = dragNode(sampleDoc(), 'save', 600, 100);
    const [region] = after.regions;
    expect(region.x + region.width).toBeGreaterThanOrEqual(720);
    expect(node(after, 'load')).toEqual(node(sampleDoc(), 'load'));
  });
});

describe('moving a collapsed region', () => {
  it('moves the circle and leaves every state where it was', () => {
    const collapsed = backend.toggleRegionCollapse(sampleDoc(), 'work', true);
    const moved = backend.moveNode(collapsed, 'work', 464, 264);
    const circle = backend.projectVisibleGraph(moved).nodes.find((item) => item.kind === 'collapsed-region')!;
    expect(circle).toMatchObject({ x: 464, y: 264 });
    expect(moved.nodes).toEqual(sampleDoc().nodes);
  });
});

describe('waypoint lists', () => {
  const points = [
    { x: 1, y: 1 },
    { x: 2, y: 2 },
  ];

  it('inserts, replaces and removes without touching the original', () => {
    const added = { x: 9, y: 9 };
    expect(insertAt(points, 1, added)).toEqual([points[0], added, points[1]]);
    expect(replaceAt(points, 0, added)).toEqual([added, points[1]]);
    expect(removeAt(points, 0)).toEqual([points[1]]);
    expect(points).toHaveLength(2);
  });
});

describe('createVertex', () => {
  const at = { x: 60, y: 300 };

  it('places every UML vertex kind with its symbol size, centered on the click', () => {
    const kinds = ['initial', 'choice', 'junction', 'shallowHistory', 'deepHistory', 'terminate'] as const;
    for (const kind of kinds) {
      const { doc, id } = createVertex(sampleDoc(), at, kind);
      const added = node(doc, id);
      expect(added).toMatchObject({ umlKind: 'pseudostate', pseudostateKind: kind, isUserCreated: true });
      expect(boxCenter(added)).toEqual(at);
      expect(added.width).toBeLessThanOrEqual(24);
    }
    const final = createVertex(sampleDoc(), at, 'final');
    expect(node(final.doc, final.id).umlKind).toBe('final');
    const sub = createVertex(sampleDoc(), at, 'submachine');
    expect(node(sub.doc, sub.id).submachine?.displayName).toBeTruthy();
  });

  it('turns fork and join bars across the layout direction', () => {
    const across = createVertex(sampleDoc(), at, 'fork', 'LR');
    const down = createVertex(sampleDoc(), at, 'join', 'TB');
    expect(node(across.doc, across.id).height).toBeGreaterThan(node(across.doc, across.id).width);
    expect(node(down.doc, down.id).width).toBeGreaterThan(node(down.doc, down.id).height);
  });

  it('puts an entry point on the nearest composite border without growing the composite', () => {
    const before = sampleDoc(); // 'work' spans x 200..580, y 40..190
    const { doc, id } = createVertex(before, { x: 190, y: 120 }, 'entryPoint');
    expect(node(doc, id).regionId).toBe('work');
    expect(boxCenter(node(doc, id))).toEqual({ x: 200, y: 120 });
    expect(doc.regions).toEqual(before.regions);
  });
});

describe('dragging a connection point', () => {
  it('slides it along the border instead of leaving the composite', () => {
    const { doc, id } = createVertex(sampleDoc(), { x: 200, y: 120 }, 'exitPoint');
    const dragged = dragNode(doc, id, 391, 400);
    expect(boxCenter(node(dragged, id))).toEqual({ x: 400, y: 190 });
    expect(dragged.regions).toEqual(doc.regions);
  });

  it('stays on its side of the border when the composite grows around another state', () => {
    const { doc, id } = createVertex(sampleDoc(), { x: 580, y: 120 }, 'exitPoint');
    const dragged = dragNode(doc, 'save', 600, 100);
    const added = createState(doc, { x: 560, y: 120 }).doc;
    for (const grown of [dragged, added]) {
      const [region] = grown.regions;
      expect(region.x + region.width).toBeGreaterThan(580);
      expect(boxCenter(node(grown, id))).toEqual({ x: region.x + region.width, y: 120 });
    }
  });
});

describe('composite states and parallel regions', () => {
  it('creates a composite and enlarges the region it was dropped into', () => {
    const { doc, id } = createComposite(sampleDoc(), { x: 390, y: 115 });
    const composite = doc.regions.find((region) => region.id === id)!;
    const parent = doc.regions.find((region) => region.id === 'work')!;
    expect(composite).toMatchObject({ role: 'composite', parentId: 'work', collapsed: false });
    expect(parent.x).toBeLessThan(composite.x);
    expect(parent.x + parent.width).toBeGreaterThan(composite.x + composite.width);
  });

  it.each(['LR', 'TB'] as const)('fits a composite into a parallel region, clear of the region names (%s)', (direction) => {
    const split = addOrthogonalRegion(sampleDoc(), 'work', direction);
    const lanes = (doc: StateMachineDocument) => doc.regions.filter((region) => region.role === 'orthogonal-region');
    const lane = lanes(split.doc)[1];
    const { doc, id } = createComposite(split.doc, { x: lane.x + 10, y: lane.y + 10 });
    const composite = doc.regions.find((region) => region.id === id)!;
    expect(composite.parentId).toBe(lane.id);
    expect(composite.x).toBeGreaterThan(lane.x);
    expect(composite.y).toBeGreaterThan(lane.y);
    expect(composite.x + composite.width).toBeLessThan(lane.x + lane.width);
    expect(composite.y + composite.height).toBeLessThan(lane.y + lane.height);
    expect(lanes(doc)).toEqual(lanes(split.doc));
    const name = computeRegionLabelBox(composite)!;
    for (const other of lanes(doc)) expect(boxesOverlap(name, computeRegionLabelBox(other)!)).toBe(false);
    for (const other of lanes(doc)) expect(boxesOverlap(composite, computeRegionLabelBox(other)!)).toBe(false);
  });

  it('splits the content into a first region and adds a second under a separator', () => {
    const { doc, id } = addOrthogonalRegion(sampleDoc(), 'work');
    const parts = doc.regions.filter((region) => region.role === 'orthogonal-region');
    expect(parts).toHaveLength(2);
    expect(node(doc, 'load').regionId).toBe(parts[0].id);
    const second = doc.regions.find((region) => region.id === id)!;
    expect(second.y).toBe(parts[0].y + parts[0].height);
    expect(second.separatorSegments?.every(([a, b]) => a.y === second.y && b.y === second.y)).toBe(true);
    // Named, so the line is broken in the middle.
    expect(second.separatorSegments).toHaveLength(2);
    expect(addOrthogonalRegion(doc, 'work').doc.regions.filter((r) => r.role === 'orthogonal-region')).toHaveLength(3);
  });

  it('refuses to split a parallel region itself', () => {
    const { doc, id } = addOrthogonalRegion(sampleDoc(), 'work');
    expect(() => addOrthogonalRegion(doc, id)).toThrow();
  });

  it('puts the next region beside the others when they stand side by side', () => {
    const parts = (doc: StateMachineDocument) => doc.regions.filter((region) => region.role === 'orthogonal-region');
    const first = addOrthogonalRegion(sampleDoc(), 'work', 'TB');
    expect(parts(first.doc)[1].x).toBe(parts(first.doc)[0].x + parts(first.doc)[0].width);
    // From then on the arrangement already there wins over the direction.
    const { doc, id } = addOrthogonalRegion(first.doc, 'work', 'LR');
    const [a, b, c] = parts(doc);
    expect(c.id).toBe(id);
    expect([b.y, c.y]).toEqual([a.y, a.y]);
    expect(c.x).toBe(b.x + b.width);
    for (const part of [b, c]) {
      expect(part.separatorSegments).toHaveLength(2);
      expect(part.separatorSegments!.every(([from, to]) => from.x === part.x && to.x === part.x)).toBe(true);
    }
    const composite = doc.regions.find((region) => region.id === 'work')!;
    expect(composite.x + composite.width).toBeGreaterThanOrEqual(c.x + c.width);
  });

  it('keeps the name written on a new vertical separator off the neighbouring state', () => {
    const { doc, id } = addOrthogonalRegion(sampleDoc(), 'work', 'TB');
    const added = doc.regions.find((region) => region.id === id)!;
    const nameHalf = computeLabelSize(added.label!, 11).width / 2;
    expect(node(doc, 'save').x + node(doc, 'save').width).toBeLessThanOrEqual(added.x - nameHalf);
  });

  it('turns a region without a role into a composite when it gets parallel regions', () => {
    const { doc } = addOrthogonalRegion(sampleDoc(), 'work');
    expect(doc.regions.find((region) => region.id === 'work')!.role).toBe('composite');
  });

  it('gives the header room back when it is emptied, but not past the content', () => {
    const before = sampleDoc().regions[0];
    const filled = updateRegion(sampleDoc(), 'work', { role: 'composite', behaviors: { entry: ['a', 'b'] } });
    const cleared = updateRegion(filled, 'work', { behaviors: undefined }).regions[0];
    expect(cleared).toMatchObject({ y: before.y, height: before.height });
    // A state moved up into the header in the meantime stays inside.
    const raised = dragNode(filled, 'load', 240, filled.regions[0].y + 30);
    const after = updateRegion(raised, 'work', { behaviors: undefined }).regions[0];
    expect(after.y).toBeLessThan(before.y);
    expect(after.y).toBeLessThanOrEqual(node(raised, 'load').y - 20);
  });

  it('grows a composite upwards when its header needs room', () => {
    const before = sampleDoc().regions[0];
    const after = updateRegion(sampleDoc(), 'work', { role: 'composite', behaviors: { entry: ['a', 'b'] } }).regions[0];
    expect(after.y).toBeLessThan(before.y);
    expect(after.y + after.height).toBe(before.y + before.height);
  });
});

describe('editing properties', () => {
  it('grows a state around its centre to fit new content, and drops cleared properties', () => {
    const before = sampleDoc();
    const filled = updateNode(before, 'idle', { behaviors: { entry: ['one', 'two', 'three'] } });
    expect(node(filled, 'idle').height).toBeGreaterThan(50);
    expect(boxCenter(node(filled, 'idle'))).toEqual(boxCenter(node(before, 'idle')));
    expect(node(filled, 'load')).toEqual(node(before, 'load'));
    expect('behaviors' in node(updateNode(filled, 'idle', { behaviors: undefined }), 'idle')).toBe(false);
  });

  it('resizes when a state turns into a symbol and back', () => {
    const choice = updateNode(sampleDoc(), 'idle', { umlKind: 'pseudostate', pseudostateKind: 'choice' });
    expect(node(choice, 'idle')).toMatchObject({ width: 24, height: 24 });
    const state = updateNode(choice, 'idle', { umlKind: 'state', pseudostateKind: undefined });
    expect(node(state, 'idle')).toMatchObject({ width: 120, height: 50 });
  });

  it('replaces imported transition wording once a part is edited', () => {
    const doc = sampleDoc();
    doc.edges[0].sourceText = 'when ready';
    expect(edge(updateEdge(doc, 'enter', { label: 'x' }), 'enter').sourceText).toBe('when ready');
    const edited = edge(updateEdge(doc, 'enter', { guard: 'ok' }), 'enter');
    expect(edited.guard).toBe('ok');
    expect('sourceText' in edited).toBe(false);
  });
});

describe('narrow and flat imported boxes', () => {
  /** 'work' alone, squeezed to the given size. */
  const squeezed = (size: { width?: number; height?: number; behaviors?: { entry: string[] } }) => {
    const doc = { ...sampleDoc(), nodes: [], edges: [] };
    doc.regions = [{ ...doc.regions[0], ...size }];
    return doc;
  };

  it.each(['LR', 'TB'] as const)('splits a 20px wide composite into usable regions in %s', (direction) => {
    const split = addOrthogonalRegion(squeezed({ width: 20 }), 'work', direction).doc;
    for (const region of split.regions) {
      expect(region.width).toBeGreaterThan(0);
      expect(region.height).toBeGreaterThan(0);
    }
    expect(() => backend.loadSavedDocument(backend.exportDocument(split))).not.toThrow();
  });

  it('never turns a flat composite inside out when its header is emptied', () => {
    const flat = squeezed({ height: 30, behaviors: { entry: ['a', 'b'] } });
    expect(updateRegion(flat, 'work', { behaviors: undefined }).regions[0].height).toBe(30);
  });
});

describe('deleteElement', () => {
  const lanes = (doc: StateMachineDocument) =>
    doc.regions.filter((region) => region.role === 'orthogonal-region').sort((a, b) => a.y - b.y);

  it('removes a state with its transitions', () => {
    const doc = deleteElement(sampleDoc(), 'node', 'load');
    expect(doc.nodes.map((item) => item.id)).toEqual(['idle', 'save']);
    expect(doc.edges.map((item) => item.id)).toEqual(['leave', 'loop']);
  });

  it('removes a region with everything inside it', () => {
    expect(countContents(sampleDoc(), 'work')).toBe(2);
    const doc = deleteElement(sampleDoc(), 'region', 'work');
    expect(doc.regions).toEqual([]);
    expect(doc.nodes.map((item) => item.id)).toEqual(['idle']);
  });

  it('hands the room of a removed parallel region to its neighbour', () => {
    const doc = addOrthogonalRegion(addOrthogonalRegion(sampleDoc(), 'work').doc, 'work').doc;
    const [first, middle, last] = lanes(doc);
    const [top, bottom] = lanes(deleteElement(doc, 'region', middle.id));
    expect(top).toMatchObject({ id: first.id, y: first.y, height: first.height + middle.height });
    expect(bottom.id).toBe(last.id);
    expect(bottom.separatorSegments?.every(([from]) => from.y === last.y)).toBe(true);
  });
});

describe('transitions to composite states', () => {
  it('connects a state and a composite, bending the way back', () => {
    const there = createTransition(sampleDoc(), 'idle', 'work');
    expect(edge(there.doc, there.id)).toMatchObject({ source: 'idle', target: 'work', waypoints: [] });
    const back = createTransition(there.doc, 'work', 'idle');
    expect(edge(back.doc, back.id).waypoints).toHaveLength(1);
    const drawn = drawEdges(backend.projectVisibleGraph(back.doc)).map((item) => item.edge.id);
    expect(drawn).toEqual(expect.arrayContaining([there.id, back.id]));
  });
});

describe('showing the target of a diagnostic', () => {
  it('expands the collapsed regions around it, and nothing else', () => {
    const closed = backend.toggleRegionCollapse(sampleDoc(), 'work', true);
    const { doc, expanded } = expandTo(closed, ['load']);
    expect(expanded.map((region) => region.id)).toEqual(['work']);
    expect(doc.regions[0].collapsed).toBe(false);
    expect(expandTo(closed, ['idle'])).toEqual({ doc: closed, expanded: [] });
  });

  it('pans, without zooming, only when it is off the canvas', () => {
    const view = { x: 0, y: 0, scale: 1 };
    expect(showBox(view, { x: 100, y: 100, width: 20, height: 20 }, 800, 600)).toBe(view);
    const panned = showBox(view, { x: 2000, y: 100, width: 20, height: 20 }, 800, 600);
    expect(panned).toEqual({ x: -1610, y: 190, scale: 1 });
  });
});

describe('parallel regions too narrow for a new element', () => {
  /** Three regions side by side, separators drawn; the first or the middle one is `width` wide. */
  const narrow = (width: number, which: 'first' | 'middle' = 'first'): StateMachineDocument => {
    const widths = which === 'first' ? [width, 150, 150] : [150, width, 150];
    const frame = { parentId: null, x: 0, y: 0, width: 600, height: 200, collapsed: false };
    const doc: StateMachineDocument = { ...sampleDoc(), nodes: [], edges: [] };
    doc.regions = [{ id: 'c', label: 'C', role: 'composite', ...frame }];
    let x = 15;
    widths.forEach((w, i) => {
      const line = (from: number, to: number): [{ x: number; y: number }, { x: number; y: number }] => [
        { x, y: from },
        { x, y: to },
      ];
      const separatorSegments = i > 0 ? [line(20, 90), line(130, 190)] : undefined;
      const lane = { id: `l${i}`, label: `Monitoring ${i}`, parentId: 'c', x, y: 20, width: w, height: 170, collapsed: false };
      doc.regions.push({ ...lane, role: 'orthogonal-region', separatorSegments });
      x += w;
    });
    return doc;
  };
  const middleOf = (doc: StateMachineDocument, id: string) => {
    const lane = doc.regions.find((region) => region.id === id)!;
    return { x: lane.x + lane.width / 2, y: lane.y + 40 };
  };

  // 36px: the box itself would cross the divider. 65px: only its name would.
  it.each([36, 65])('refuses a composite that a %ipx region cannot hold', (width) => {
    const doc = narrow(width);
    expect(() => createComposite(doc, middleOf(doc, 'l0'))).toThrow(/too small/);
  });

  it('refuses a state squeezed between two dividers, but not a small pseudostate', () => {
    const doc = narrow(65, 'middle');
    expect(() => createState(doc, middleOf(doc, 'l1'))).toThrow(/too small/);
    expect(() => createVertex(doc, middleOf(doc, 'l1'), 'submachine')).toThrow(/too small/);
    expect(() => createVertex(doc, middleOf(doc, 'l1'), 'choice')).not.toThrow();
    // At the end of the row a region can still grow outwards.
    const end = narrow(65);
    expect(() => createState(end, middleOf(end, 'l0'))).not.toThrow();
  });

  it('puts a composite where it fits, clear of the names on both dividers', () => {
    const doc = narrow(150, 'middle');
    const { doc: next, id } = createComposite(doc, middleOf(doc, 'l1'));
    const composite = next.regions.find((region) => region.id === id)!;
    const lane = next.regions.find((region) => region.id === 'l1')!;
    const name = computeRegionLabelBox(composite)!;
    expect(composite.width).toBeGreaterThanOrEqual(name.width);
    for (const box of [composite, name]) {
      expect(box.x).toBeGreaterThanOrEqual(lane.x);
      expect(box.x + box.width).toBeLessThanOrEqual(lane.x + lane.width);
      for (const other of next.regions.filter((region) => region.role === 'orthogonal-region')) {
        expect(boxesOverlap(box, computeRegionLabelBox(other)!)).toBe(false);
      }
    }
  });
});
