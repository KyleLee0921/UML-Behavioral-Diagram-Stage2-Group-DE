/** Document edits the UI performs. Pure functions over the §4 contract. */
import type {
  LayoutDirection,
  Point,
  PseudostateKind,
  RegionNode,
  StateMachineDocument,
  StateNode,
  TransitionEdge,
} from '../types/graph';
import { backend } from './backend';
import { bentMidpoint, boxCenter, boxContains, selfLoopWaypoints, type Box } from './geometry';
import {
  boxesOverlap,
  computeCompositeHeaderHeight,
  computeLabelSize,
  computeRegionLabelBox,
  computeUmlNodeSize,
} from './umlGeometry';

const NEW_NODE_SIZE = { width: 120, height: 50 };
const NEW_COMPOSITE_SIZE = { width: 260, height: 170 };
const NEW_ORTHOGONAL_HEIGHT = 100;
const NEW_ORTHOGONAL_WIDTH = 160;
const ORTHOGONAL_PADDING = 12;
/** Narrow or flat boxes can be imported; edits must not turn them inside out. */
const MIN_ORTHOGONAL_WIDTH = 120;
const MIN_REGION_HEIGHT = 40;
const FIT_MARGIN = 4;
const REGION_MARGIN = 24;
/** How close to a border a click must be to put an entry/exit point on it. */
const PORT_REACH = 24;

/** What the "add" tool can place as a vertex. */
export type VertexChoice = 'state' | 'submachine' | 'final' | PseudostateKind;
/** ...plus the composite state, which is a region in this model. */
export type ElementChoice = VertexChoice | 'composite';

export interface Created {
  doc: StateMachineDocument;
  id: string;
}

function unusedNumber(doc: StateMachineDocument, prefix: string): number {
  const taken = new Set([...doc.nodes, ...doc.edges, ...doc.regions].map((item) => item.id));
  let n = 1;
  while (taken.has(`${prefix}${n}`)) n++;
  return n;
}

/** Deepest region containing `point`, among those currently drawn as boxes. */
function regionAt(doc: StateMachineDocument, point: Point): string | null {
  const hits = backend.projectVisibleGraph(doc).regions.filter((region) => boxContains(region, point));
  // Child regions sit inside their parent, so the deepest hit is nobody's parent.
  return hits.find((region) => !hits.some((other) => other.parentId === region.id))?.id ?? null;
}

// --- connection points and orthogonal regions -------------------------------

function isConnectionPoint(node: Pick<StateNode, 'umlKind' | 'pseudostateKind'>): boolean {
  return node.umlKind === 'pseudostate' && (node.pseudostateKind === 'entryPoint' || node.pseudostateKind === 'exitPoint');
}

/** The composite whose border an entry/exit point sits on: its region, skipping orthogonal ones. */
function portOwner(doc: StateMachineDocument, node: StateNode): RegionNode | undefined {
  const byId = new Map(doc.regions.map((region) => [region.id, region]));
  let region = node.regionId ? byId.get(node.regionId) : undefined;
  for (let hops = 0; region?.role === 'orthogonal-region' && hops < doc.regions.length; hops++) {
    region = region.parentId ? byId.get(region.parentId) : undefined;
  }
  return region;
}

/** The point of each side of `box` closest to `point`: left, right, top, bottom. */
function borderPoints(box: Box, point: Point): Point[] {
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const x = Math.min(right, Math.max(box.x, point.x));
  const y = Math.min(bottom, Math.max(box.y, point.y));
  return [
    { x: box.x, y },
    { x: right, y },
    { x, y: box.y },
    { x, y: bottom },
  ];
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

function nearestOnBorder(box: Box, point: Point): { at: Point; distance: number } {
  return borderPoints(box, point)
    .map((at) => ({ at, distance: distance(at, point) }))
    .reduce((best, side) => (side.distance < best.distance ? side : best));
}

/**
 * Every entry/exit point onto the border of its composite. A point that sat on
 * one side of it in `previous` stays on that side when the composite changes shape.
 */
export function snapPorts(doc: StateMachineDocument, previous: StateMachineDocument = doc): StateMachineDocument {
  let changed = false;
  const nodes = doc.nodes.map((node) => {
    const owner = isConnectionPoint(node) ? portOwner(doc, node) : undefined;
    if (!owner || owner.collapsed) return node;
    const center = boxCenter(node);
    const before = previous.regions.find((region) => region.id === owner.id);
    const side = before ? borderPoints(before, center).findIndex((at) => distance(at, center) < 0.5) : -1;
    const at = side >= 0 ? borderPoints(owner, center)[side] : nearestOnBorder(owner, center).at;
    const x = at.x - node.width / 2;
    const y = at.y - node.height / 2;
    if (x === node.x && y === node.y) return node;
    changed = true;
    return { ...node, x, y };
  });
  return changed ? { ...doc, nodes } : doc;
}

type Segment = [Point, Point];

const spread = (values: number[]) => Math.max(...values) - Math.min(...values);

/** Parallel regions one above another (as left-to-right layout puts them), not side by side. */
function isStacked(parts: RegionNode[]): boolean {
  return spread(parts.map((part) => part.y)) >= spread(parts.map((part) => part.x));
}

/**
 * Dashed lines between the parallel regions of one composite: along the near edge
 * of every region but the first, broken in the middle where the region is named.
 */
function separatorsFor(composite: RegionNode, parts: RegionNode[]): Map<string, Segment[]> {
  const stacked = isStacked(parts);
  const ordered = [...parts].sort((a, b) => (stacked ? a.y - b.y : a.x - b.x));
  return new Map(
    ordered.slice(1).map((part) => {
      const from = stacked ? composite.x : part.y;
      const to = stacked ? composite.x + composite.width : composite.y + composite.height;
      const name = !part.anonymous && part.label?.trim() ? computeLabelSize(part.label, 11) : null;
      const gap = name ? (stacked ? name.width : name.height) / 2 + 5 : 0;
      const middle = (from + to) / 2;
      const spans = name ? [[from, middle - gap], [middle + gap, to]] : [[from, to]];
      const segments = spans
        .filter(([a, b]) => b > a)
        .map(([a, b]): Segment =>
          stacked ? [{ x: a, y: part.y }, { x: b, y: part.y }] : [{ x: part.x, y: a }, { x: part.x, y: b }],
        );
      return [part.id, segments];
    }),
  );
}

function refreshSeparators(doc: StateMachineDocument): StateMachineDocument {
  const segments = new Map<string, Segment[]>();
  const parts = new Set<string>();
  for (const composite of doc.regions) {
    const children = doc.regions.filter(
      (region) => region.parentId === composite.id && region.role === 'orthogonal-region',
    );
    if (children.length === 0) continue;
    children.forEach((child) => parts.add(child.id));
    for (const [id, lines] of separatorsFor(composite, children)) segments.set(id, lines);
  }
  if (parts.size === 0) return doc;
  return {
    ...doc,
    regions: doc.regions.map((region) =>
      parts.has(region.id) ? { ...region, separatorSegments: segments.get(region.id) } : region,
    ),
  };
}

/** Keep border points and separators attached after a composite changed shape. */
function settle(doc: StateMachineDocument, previous: StateMachineDocument): StateMachineDocument {
  return refreshSeparators(snapPorts(doc, previous));
}

/** Enlarge the ancestors of `regionId` so that each still surrounds its child. */
function growAncestors(regions: RegionNode[], regionId: string): RegionNode[] {
  const byId = new Map(regions.map((region) => [region.id, { ...region }]));
  let child = byId.get(regionId);
  for (let hops = 0; child?.parentId && hops < regions.length; hops++) {
    const parent = byId.get(child.parentId);
    if (!parent) break;
    const left = Math.min(parent.x, child.x - REGION_MARGIN);
    const top = Math.min(parent.y, child.y - REGION_MARGIN);
    const right = Math.max(parent.x + parent.width, child.x + child.width + REGION_MARGIN);
    const bottom = Math.max(parent.y + parent.height, child.y + child.height + REGION_MARGIN);
    Object.assign(parent, { x: left, y: top, width: right - left, height: bottom - top });
    child = parent;
  }
  return regions.map((region) => byId.get(region.id)!);
}

// --- creating ---------------------------------------------------------------

const NO_ROOM = 'This orthogonal region is too small for the element. Try a larger region.';

/** Refuse a new state that would reach into the neighbouring parallel region. */
function keptInRegion(doc: StateMachineDocument, nodeId: string): StateMachineDocument {
  const node = doc.nodes.find((item) => item.id === nodeId)!;
  const lane = doc.regions.find((item) => item.id === node.regionId && item.role === 'orthogonal-region');
  const spills = doc.regions.some(
    (other) =>
      lane !== undefined &&
      other.id !== lane.id &&
      other.parentId === lane.parentId &&
      other.role === 'orthogonal-region' &&
      boxesOverlap(node, other),
  );
  if (spills) throw new Error(NO_ROOM);
  return doc;
}

/** A new state centered on `center`, joining whatever region it was dropped into. */
export function createState(doc: StateMachineDocument, center: Point, regionId = regionAt(doc, center)): Created {
  const n = unusedNumber(doc, 'user-state-');
  const id = `user-state-${n}`;
  const x = center.x - NEW_NODE_SIZE.width / 2;
  const y = center.y - NEW_NODE_SIZE.height / 2;
  const added = backend.addNode(doc, {
    id,
    label: `State ${n}`,
    x,
    y,
    ...NEW_NODE_SIZE,
    regionId,
  });
  // moveNode owns the "grow the region around its child" rule.
  return { id, doc: settle(keptInRegion(backend.moveNode(added, id, x, y), id), doc) };
}

/** Any UML vertex centered on `center`. Fork and join bars follow the layout direction. */
export function createVertex(
  doc: StateMachineDocument,
  center: Point,
  choice: VertexChoice,
  direction: LayoutDirection = 'LR',
  containingRegion = regionAt(doc, center),
): Created {
  if (choice === 'state') return createState(doc, center, containingRegion);
  const prefix = `user-${choice}-`;
  const n = unusedNumber(doc, prefix);
  const id = `${prefix}${n}`;
  const content: Pick<StateNode, 'label' | 'umlKind' | 'pseudostateKind' | 'submachine'> =
    choice === 'submachine'
      ? {
          umlKind: 'submachine',
          label: `State ${n}`,
          submachine: { id: `submachine-${n}`, displayName: `Submachine ${n}` },
        }
      : choice === 'final'
        ? { umlKind: 'final' }
        : { umlKind: 'pseudostate', pseudostateKind: choice };
  const fit = computeUmlNodeSize({ id, ...content }, direction);
  const size =
    choice === 'submachine'
      ? { width: Math.max(fit.width, NEW_NODE_SIZE.width), height: Math.max(fit.height, NEW_NODE_SIZE.height) }
      : fit;
  const x = center.x - size.width / 2;
  const y = center.y - size.height / 2;
  const node = { id, ...content, x, y, ...size };

  if (isConnectionPoint(content)) {
    // Not through addNode: a point on a border must not make the composite grow.
    const near = backend
      .projectVisibleGraph(doc)
      .regions.filter(
        (region) =>
          doc.regions.find((item) => item.id === region.id)?.role !== 'orthogonal-region' &&
          nearestOnBorder(region, center).distance <= PORT_REACH,
      )
      .sort((a, b) => nearestOnBorder(a, center).distance - nearestOnBorder(b, center).distance)[0];
    const regionId = near?.id ?? containingRegion;
    return { id, doc: snapPorts({ ...doc, nodes: [...doc.nodes, { ...node, regionId, isUserCreated: true }] }) };
  }

  const added = backend.addNode(doc, { ...node, regionId: containingRegion });
  return { id, doc: settle(keptInRegion(backend.moveNode(added, id, x, y), id), doc) };
}

/** The parts of `room` left over around `hole`. */
function around(room: Box, hole: Box): Box[] {
  const parts = [
    { ...room, height: hole.y - room.y },
    { ...room, y: hole.y + hole.height, height: room.y + room.height - hole.y - hole.height },
    { ...room, width: hole.x - room.x },
    { ...room, x: hole.x + hole.width, width: room.x + room.width - hole.x - hole.width },
  ];
  return parts.filter((part) => part.width > 0 && part.height > 0);
}

/**
 * Room for a box of at least `need` in a parallel region, nearest to `at` and
 * clear of the region names written on its edges. A state's own name sits on its
 * top border, so half the height of such a name is kept free above the box.
 */
function roomIn(
  doc: StateMachineDocument,
  lane: RegionNode,
  at: Point,
  need: { width: number; height: number },
): Box | undefined {
  let rooms: Box[] = [lane];
  for (const part of doc.regions) {
    if (part.parentId !== lane.parentId || part.role !== 'orthogonal-region') continue;
    const name = computeRegionLabelBox(part);
    if (name) rooms = rooms.flatMap((room) => (boxesOverlap(room, name) ? around(room, name) : [room]));
  }
  const head = computeLabelSize('A', 12).height / 2;
  const off = (room: Box) =>
    distance(at, {
      x: Math.max(room.x, Math.min(at.x, room.x + room.width)),
      y: Math.max(room.y, Math.min(at.y, room.y + room.height)),
    });
  return rooms
    .map((room) => ({
      x: room.x + FIT_MARGIN,
      y: room.y + head,
      width: room.width - FIT_MARGIN * 2,
      height: room.height - head - FIT_MARGIN,
    }))
    .filter((room) => room.width >= need.width && room.height >= need.height)
    .sort((a, b) => off(a) - off(b))[0];
}

/** `box`, shrunk and shifted as needed to lie within `frame`. */
function fitInside(box: Box, frame: Box): Box {
  const width = Math.min(box.width, frame.width);
  const height = Math.min(box.height, frame.height);
  const within = (at: number, start: number, end: number) => Math.max(start, Math.min(at, end));
  return {
    x: within(box.x, frame.x, frame.x + frame.width - width),
    y: within(box.y, frame.y, frame.y + frame.height - height),
    width,
    height,
  };
}

/** A new, empty composite state, nested in whatever region it was dropped into. */
export function createComposite(doc: StateMachineDocument, center: Point, parentId = regionAt(doc, center)): Created {
  const n = unusedNumber(doc, 'user-composite-');
  const id = `user-composite-${n}`;
  const lane = doc.regions.find((item) => item.id === parentId && item.role === 'orthogonal-region');
  const label = `Composite ${n}`;
  let box: Box = {
    x: center.x - NEW_COMPOSITE_SIZE.width / 2,
    y: center.y - NEW_COMPOSITE_SIZE.height / 2,
    ...NEW_COMPOSITE_SIZE,
  };
  if (lane) {
    // A parallel region cannot grow without running over its neighbour, so the new state has to fit.
    const need = { width: computeLabelSize(label, 12).width, height: MIN_REGION_HEIGHT };
    const room = roomIn(doc, lane, center, need);
    if (!room) throw new Error(NO_ROOM);
    box = fitInside(box, room);
  }
  const region: RegionNode = { id, label, parentId, ...box, collapsed: false, role: 'composite' };
  const regions = [...doc.regions, region];
  return { id, doc: settle({ ...doc, regions: lane ? regions : growAncestors(regions, id) }, doc) };
}

/**
 * A new parallel region: below the others, or beside them when they already stand
 * side by side. The first call turns the content that is already there into the
 * first of two regions, split the way Auto Layout would in `direction`.
 */
export function addOrthogonalRegion(
  doc: StateMachineDocument,
  compositeId: string,
  direction: LayoutDirection = 'LR',
): Created {
  const composite = doc.regions.find((region) => region.id === compositeId);
  if (!composite || composite.role === 'orthogonal-region' || composite.collapsed) {
    throw new Error('Expand the composite state to add an orthogonal region.');
  }
  const taken = [...doc.nodes, ...doc.edges, ...doc.regions].map((item) => item.id);
  const nextRegion = (used: string[]) => {
    let n = 1;
    while (taken.includes(`user-region-${n}`) || used.includes(`user-region-${n}`)) n++;
    return { id: `user-region-${n}`, label: `Region ${n}` };
  };
  const part = (name: { id: string; label: string }, box: Box): RegionNode => ({
    ...name,
    parentId: compositeId,
    ...box,
    collapsed: false,
    role: 'orthogonal-region',
  });
  const full = {
    x: composite.x + ORTHOGONAL_PADDING,
    width: Math.max(MIN_ORTHOGONAL_WIDTH, composite.width - ORTHOGONAL_PADDING * 2),
  };

  const existing = doc.regions.filter(
    (region) => region.parentId === compositeId && region.role === 'orthogonal-region',
  );
  const beside = existing.length > 1 ? !isStacked(existing) : direction === 'TB';
  let parts = existing;
  let nodes = doc.nodes;
  let regions = doc.regions;
  if (existing.length === 0) {
    const inside = nodes.filter((node) => node.regionId === compositeId && !isConnectionPoint(node));
    const children = regions.filter((region) => region.parentId === compositeId);
    const header = composite.y + Math.max(computeCompositeHeaderHeight(composite) + 6, 20);
    const top = Math.min(header, ...[...inside, ...children].map((item) => item.y - 4));
    const first = part(nextRegion([]), {
      ...full,
      y: top,
      height: Math.max(NEW_ORTHOGONAL_HEIGHT, composite.y + composite.height - ORTHOGONAL_PADDING - top),
    });
    const moved = new Set(inside.map((node) => node.id));
    nodes = nodes.map((node) => (moved.has(node.id) ? { ...node, regionId: first.id } : node));
    regions = [
      ...regions.map((region) => (region.parentId === compositeId ? { ...region, parentId: first.id } : region)),
      first,
    ];
    parts = [first];
  }

  const name = nextRegion(parts.map((region) => region.id));
  const bottom = Math.max(...parts.map((region) => region.y + region.height));
  let last: RegionNode;
  if (beside) {
    // The new name is written on the separator, so the neighbour's content has to stay clear of it.
    const neighbour = parts.reduce((a, b) => (b.x + b.width > a.x + a.width ? b : a));
    const clear = computeLabelSize(name.label, 11).width / 2 + 4;
    const content = [
      ...nodes.filter((node) => node.regionId === neighbour.id && !isConnectionPoint(node)),
      ...regions.filter((region) => region.parentId === neighbour.id),
    ];
    const width = Math.max(
      MIN_ORTHOGONAL_WIDTH,
      neighbour.width,
      ...content.map((item) => item.x + item.width + clear - neighbour.x),
    );
    const top = Math.min(...parts.map((region) => region.y));
    regions = regions.map((region) => (region.id === neighbour.id ? { ...region, width } : region));
    last = part(name, { x: neighbour.x + width, y: top, width: NEW_ORTHOGONAL_WIDTH, height: bottom - top });
  } else {
    last = part(name, { ...full, y: bottom, height: NEW_ORTHOGONAL_HEIGHT });
  }

  const width = Math.max(composite.width, last.x + last.width + ORTHOGONAL_PADDING - composite.x);
  const height = Math.max(composite.height, last.y + last.height + ORTHOGONAL_PADDING - composite.y);
  // A state with parallel regions is a composite state, whatever the region was before.
  regions = [
    ...regions.map((region) =>
      region.id === compositeId ? { ...region, role: 'composite' as const, width, height } : region,
    ),
    last,
  ];
  return { id: last.id, doc: settle({ ...doc, nodes, regions: growAncestors(regions, compositeId) }, doc) };
}

// A straight line would hide under an existing edge between the same two states,
// and a self-loop would have no length, so those start out bent.
function initialWaypoints(doc: StateMachineDocument, sourceId: string, targetId: string): Point[] {
  // Either end may be a composite state, which is a region here.
  const boxOf = (id: string): Box | undefined =>
    doc.nodes.find((node) => node.id === id) ?? doc.regions.find((region) => region.id === id);
  const source = boxOf(sourceId);
  const target = boxOf(targetId);
  if (!source || !target) return [];
  const existing = doc.edges.filter(
    (edge) =>
      (edge.source === sourceId && edge.target === targetId) ||
      (edge.source === targetId && edge.target === sourceId),
  ).length;
  if (sourceId === targetId) {
    return selfLoopWaypoints(source).map((point) => ({ x: point.x, y: point.y - existing * 20 }));
  }
  return existing ? [bentMidpoint(boxCenter(source), boxCenter(target), 30 * existing)] : [];
}

export function createTransition(doc: StateMachineDocument, sourceId: string, targetId: string): Created {
  const id = `user-edge-${unusedNumber(doc, 'user-edge-')}`;
  const waypoints = initialWaypoints(doc, sourceId, targetId);
  return { id, doc: backend.addEdge(doc, { id, source: sourceId, target: targetId, waypoints }) };
}

// --- moving -----------------------------------------------------------------

/**
 * Move one state. Its self-loops belong to it and travel along; nothing else
 * moves, except that points on a border stay on it. An entry/exit point slides
 * along its composite's border instead of leaving it.
 */
export function dragNode(doc: StateMachineDocument, nodeId: string, x: number, y: number): StateMachineDocument {
  const node = doc.nodes.find((item) => item.id === nodeId);
  if (!node) return doc;
  const onBorder = isConnectionPoint(node) && portOwner(doc, node) !== undefined;
  const moved = settle(
    onBorder
      ? { ...doc, nodes: doc.nodes.map((item) => (item.id === nodeId ? { ...item, x, y } : item)) }
      : backend.moveNode(doc, nodeId, x, y),
    doc,
  );
  const after = moved.nodes.find((item) => item.id === nodeId)!;
  const dx = after.x - node.x;
  const dy = after.y - node.y;
  return doc.edges
    .filter((edge) => edge.source === nodeId && edge.target === nodeId && edge.waypoints.length > 0)
    .reduce(
      (next, edge) =>
        backend.updateEdgeWaypoints(
          next,
          edge.id,
          edge.waypoints.map((point) => ({ x: point.x + dx, y: point.y + dy })),
        ),
      moved,
    );
}

// --- editing properties -----------------------------------------------------

/** `undefined` in a patch removes the property, so saved files stay clean. */
function patched<T extends object>(item: T, patch: Partial<T>): T {
  const next = { ...item, ...patch };
  for (const key of Object.keys(patch) as (keyof T)[]) {
    if (patch[key] === undefined) delete next[key];
  }
  return next;
}

export type NodePatch = Partial<
  Pick<
    StateNode,
    'label' | 'umlKind' | 'pseudostateKind' | 'behaviors' | 'submachine' | 'internalTransitions' | 'anonymous'
  >
>;

/** Edit a vertex. It resizes around its own centre to fit; nothing else is laid out. */
export function updateNode(
  doc: StateMachineDocument,
  nodeId: string,
  patch: NodePatch,
  direction: LayoutDirection = 'LR',
): StateMachineDocument {
  const node = doc.nodes.find((item) => item.id === nodeId);
  if (!node) return doc;
  const next = patched<StateNode>(node, patch);
  const symbol = (item: StateNode) => item.umlKind === 'pseudostate' || item.umlKind === 'final';
  const kindChanged = next.umlKind !== node.umlKind || next.pseudostateKind !== node.pseudostateKind;
  let { width, height } = node;
  if (symbol(next)) {
    if (kindChanged) ({ width, height } = computeUmlNodeSize(next, direction));
  } else {
    if (symbol(node)) ({ width, height } = NEW_NODE_SIZE);
    const fit = computeUmlNodeSize(next, direction);
    width = Math.max(width, fit.width);
    height = Math.max(height, fit.height);
  }
  const resized = width !== node.width || height !== node.height;
  const x = node.x + (node.width - width) / 2;
  const y = node.y + (node.height - height) / 2;
  const updated = {
    ...doc,
    nodes: doc.nodes.map((item) => (item.id === nodeId ? { ...next, x, y, width, height } : item)),
  };
  if (isConnectionPoint(next)) return snapPorts(updated);
  return resized ? settle(backend.moveNode(updated, nodeId, x, y), doc) : updated;
}

export type EdgePatch = Partial<Pick<TransitionEdge, 'label' | 'triggers' | 'guard' | 'effect' | 'sourceText'>>;

export function updateEdge(doc: StateMachineDocument, edgeId: string, patch: EdgePatch): StateMachineDocument {
  // Imported wording (`sourceText`) wins over the parts, so editing a part retires it.
  const parts = 'triggers' in patch || 'guard' in patch || 'effect' in patch;
  const changes: EdgePatch = parts && !('sourceText' in patch) ? { ...patch, sourceText: undefined } : patch;
  return {
    ...doc,
    edges: doc.edges.map((edge) => (edge.id === edgeId ? patched<TransitionEdge>(edge, changes) : edge)),
  };
}

export type RegionPatch = Partial<
  Pick<RegionNode, 'label' | 'anonymous' | 'role' | 'behaviors' | 'internalTransitions'>
>;

/**
 * Edit a region. A composite whose header gets taller grows upwards, clear of its
 * content, and gives that room back when the header gets shorter again.
 */
export function updateRegion(doc: StateMachineDocument, regionId: string, patch: RegionPatch): StateMachineDocument {
  const region = doc.regions.find((item) => item.id === regionId);
  if (!region) return doc;
  const next = patched<RegionNode>(region, patch);
  if (next.role !== 'orthogonal-region') delete next.separatorSegments;
  let extra = computeCompositeHeaderHeight(next) - computeCompositeHeaderHeight(region);
  if (extra < 0) {
    // Never down past the content, which may have been moved up since the header grew.
    const content = [
      ...doc.nodes.filter((node) => node.regionId === regionId && !isConnectionPoint(node)),
      ...doc.regions.filter((item) => item.parentId === regionId),
    ];
    const needed = Math.max(computeCompositeHeaderHeight(next) + 6, 20);
    const room = Math.min(...content.map((item) => item.y - needed)) - region.y;
    extra = -Math.max(0, Math.min(-extra, room, region.height - MIN_REGION_HEIGHT));
  }
  next.y -= extra;
  next.height += extra;
  let regions = doc.regions.map((item) => (item.id === regionId ? next : item));
  if (extra > 0) regions = growAncestors(regions, regionId);
  return settle({ ...doc, regions }, doc);
}

// --- removing ---------------------------------------------------------------

export type ElementKind = 'node' | 'edge' | 'region';

/** How many states and regions sit inside a region, at any depth: deleting it takes them along. */
export function countContents(doc: StateMachineDocument, regionId: string): number {
  const inside = new Set([regionId]);
  // A Set also visits what is added while it is walked, so this reaches every depth.
  for (const id of inside) {
    for (const region of doc.regions) if (region.parentId === id) inside.add(region.id);
  }
  return inside.size - 1 + doc.nodes.filter((node) => node.regionId && inside.has(node.regionId)).length;
}

/** Remove one element and whatever depends on it; a neighbour takes over a removed parallel region. */
export function deleteElement(doc: StateMachineDocument, kind: ElementKind, id: string): StateMachineDocument {
  return refreshSeparators(backend.removeElement(doc, id, kind));
}

// --- showing ----------------------------------------------------------------

/** Expand every collapsed region that hides one of these states or regions. */
export function expandTo(doc: StateMachineDocument, ids: string[]): { doc: StateMachineDocument; expanded: RegionNode[] } {
  const byId = new Map(doc.regions.map((region) => [region.id, region]));
  const hiding = new Set<RegionNode>();
  for (const id of ids) {
    let parent = doc.nodes.find((node) => node.id === id)?.regionId ?? byId.get(id)?.parentId;
    for (let hops = 0; parent && hops < doc.regions.length; hops++) {
      const region = byId.get(parent);
      if (region?.collapsed) hiding.add(region);
      parent = region?.parentId;
    }
  }
  const expanded = [...hiding];
  const opened = expanded.reduce((next, region) => backend.toggleRegionCollapse(next, region.id, false), doc);
  return { doc: opened, expanded };
}

export function insertAt(points: Point[], index: number, point: Point): Point[] {
  return [...points.slice(0, index), point, ...points.slice(index)];
}

export function removeAt(points: Point[], index: number): Point[] {
  return points.filter((_, i) => i !== index);
}

export function replaceAt(points: Point[], index: number, point: Point): Point[] {
  return points.map((existing, i) => (i === index ? point : existing));
}
