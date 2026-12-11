import {
  attachPort,
  fillRemovedLane,
  laneInsets,
  laneMovementLimits,
  proxySize,
  refreshDividers,
} from './regionGeometry';
import { computeUmlNodeSize } from '../editor/umlGeometry';
import type {
  LayoutDirection,
  Point,
  RegionNode,
  StateMachineDocument,
  StateNode,
  SubmachineDisplayMode,
  TransitionEdge,
} from '../types/graph';

const REGION_EXPAND_MARGIN = 24;
const DEFAULT_COLLAPSED_RADIUS = 36;

function clonePoint(p: Point): Point {
  return { x: p.x, y: p.y };
}

export function cloneDocument(doc: StateMachineDocument): StateMachineDocument {
  return structuredClone(doc);
}

/**
 * Expands ancestor regions just enough to keep a moved node or collapsed child circle
 * inside them, without touching any other node's coordinates.
 */
function ensureEnclosingRegions(
  doc: StateMachineDocument,
  previous: StateMachineDocument,
  startRegionId: string | null,
  bounds: { x: number; y: number; width: number; height: number },
): void {
  const regionMap = new Map<string, RegionNode>(doc.regions.map((r) => [r.id, r]));
  let currentId = startRegionId;
  let childMinX = bounds.x;
  let childMinY = bounds.y;
  let childMaxX = bounds.x + bounds.width;
  let childMaxY = bounds.y + bounds.height;

  let margin = REGION_EXPAND_MARGIN;
  const visited = new Set<string>();
  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const region = regionMap.get(currentId);
    if (!region || region.collapsed) {
      break;
    }

    const limits = laneMovementLimits(previous, region.id);
    const reqMinX = Math.max(childMinX - margin, limits?.axis === 'x' ? limits.start : -Infinity);
    const reqMinY = Math.max(childMinY - margin, limits?.axis === 'y' ? limits.start : -Infinity);
    const reqMaxX = Math.min(childMaxX + margin, limits?.axis === 'x' ? limits.end : Infinity);
    const reqMaxY = Math.min(childMaxY + margin, limits?.axis === 'y' ? limits.end : Infinity);

    const curMaxX = region.x + region.width;
    const curMaxY = region.y + region.height;

    const nextMinX = Math.min(region.x, reqMinX);
    const nextMinY = Math.min(region.y, reqMinY);
    const nextMaxX = Math.max(curMaxX, reqMaxX);
    const nextMaxY = Math.max(curMaxY, reqMaxY);

    region.x = nextMinX;
    region.y = nextMinY;
    region.width = nextMaxX - nextMinX;
    region.height = nextMaxY - nextMinY;

    childMinX = region.x;
    childMinY = region.y;
    childMaxX = region.x + region.width;
    childMaxY = region.y + region.height;
    if (region.role === 'orthogonal-region') {
      const inset = laneInsets(previous, region);
      if (inset?.axis === 'x') {
        childMinX -= inset.before;
        childMaxX += inset.after;
      } else if (inset?.axis === 'y') {
        childMinY -= inset.before;
        childMaxY += inset.after;
      }
      margin = 0;
    } else {
      margin = REGION_EXPAND_MARGIN;
    }
    refreshDividers(doc, region, previous);
    currentId = region.parentId;
  }
}

/**
 * Moves a single node (or a collapsed region's circular proxy node) to top-left (x, y).
 * Never moves other nodes or triggers global relayout.
 */
export function moveNode(doc: StateMachineDocument, nodeId: string, x: number, y: number): StateMachineDocument {
  const next = cloneDocument(doc);
  const target = next.nodes.find((n) => n.id === nodeId);
  if (target) {
    const origin = { x: target.x, y: target.y };
    target.x = x;
    target.y = y;
    if (!attachPort(next, target)) {
      const limits = target.regionId ? laneMovementLimits(doc, target.regionId) : undefined;
      if (limits) {
        const { axis, size, start, end } = limits;
        const latest = end - target[size];
        target[axis] = latest < start ? origin[axis] : Math.max(start, Math.min(latest, target[axis]));
      }
      ensureEnclosingRegions(next, doc, target.regionId, target);
    }
    return next;
  }

  const collapsedRegion = next.regions.find((r) => r.id === nodeId);
  if (collapsedRegion) {
    const { width, height } = proxySize(collapsedRegion);
    collapsedRegion.collapsedPosition = { x: x + width / 2, y: y + height / 2 };
    ensureEnclosingRegions(next, doc, collapsedRegion.parentId, { x, y, width, height });
    return next;
  }

  throw new Error(`Node not found: ${nodeId}`);
}

/**
 * Updates waypoints for an edge without altering its semantic source or target.
 */
export function updateEdgeWaypoints(
  doc: StateMachineDocument,
  edgeId: string,
  waypoints: Point[],
): StateMachineDocument {
  const next = cloneDocument(doc);
  const edge = next.edges.find((e) => e.id === edgeId);
  if (!edge) {
    throw new Error(`Edge not found: ${edgeId}`);
  }
  edge.waypoints = waypoints.map(clonePoint);
  return next;
}

/**
 * Adds a user-created state node to the Underlying Graph.
 */
export function addNode(doc: StateMachineDocument, node: Omit<StateNode, 'isUserCreated'>): StateMachineDocument {
  if (doc.nodes.some((n) => n.id === node.id)) {
    throw new Error(`Duplicate node id: ${node.id}`);
  }
  if (doc.regions.some((r) => r.id === node.id)) {
    throw new Error(`Node id collides with existing region id: ${node.id}`);
  }
  if (node.regionId !== null && !doc.regions.some((r) => r.id === node.regionId)) {
    throw new Error(`Region not found for node ${node.id}: ${node.regionId}`);
  }
  const next = cloneDocument(doc);
  const created: StateNode = {
    ...structuredClone(node),
    isUserCreated: true,
  };
  next.nodes.push(created);
  if (!attachPort(next, created)) ensureEnclosingRegions(next, doc, created.regionId, created);
  return next;
}

/**
 * Adds a user-created transition edge between two existing nodes.
 */
export function addEdge(
  doc: StateMachineDocument,
  edge: Omit<TransitionEdge, 'isUserCreated'>,
): StateMachineDocument {
  if (doc.edges.some((e) => e.id === edge.id)) {
    throw new Error(`Duplicate edge id: ${edge.id}`);
  }
  if (![...doc.nodes, ...doc.regions].some((n) => n.id === edge.source)) {
    throw new Error(`Edge source node not found: ${edge.source}`);
  }
  if (![...doc.nodes, ...doc.regions].some((n) => n.id === edge.target)) {
    throw new Error(`Edge target node not found: ${edge.target}`);
  }
  const next = cloneDocument(doc);
  next.edges.push({
    ...structuredClone(edge),
    isUserCreated: true,
  });
  return next;
}

/**
 * Toggles collapse/expand state for a region.
 *
 * CRITICAL INVARIANTS:
 * - Never deletes internal nodes, sub-regions, or internal edges from UnderlyingGraph.
 * - Never modifies any other node's coordinates.
 * - Never overwrites original edge source/target or waypoints.
 */
export function toggleRegionCollapse(
  doc: StateMachineDocument,
  regionId: string,
  collapsed?: boolean,
): StateMachineDocument {
  const next = cloneDocument(doc);
  const region = next.regions.find((r) => r.id === regionId);
  if (!region) {
    throw new Error(`Region not found: ${regionId}`);
  }

  const targetState = collapsed !== undefined ? collapsed : getRegionDisplayMode(region) !== 'collapsed';
  const targetMode: SubmachineDisplayMode = targetState ? 'collapsed' : 'expanded';
  region.collapsed = targetState;
  region.displayMode = targetMode;

  if (targetState) {
    if (!region.collapsedPosition) {
      region.collapsedPosition = {
        x: region.x + region.width / 2,
        y: region.y + region.height / 2,
      };
    }
    if (region.collapsedRadius === undefined) {
      region.collapsedRadius = DEFAULT_COLLAPSED_RADIUS;
    }
  }

  return next;
}

export function getRegionDisplayMode(
  region: Pick<RegionNode, 'collapsed' | 'displayMode'>,
): SubmachineDisplayMode {
  return region.displayMode ?? (region.collapsed ? 'collapsed' : 'expanded');
}

export function setRegionDisplayMode(
  doc: StateMachineDocument,
  regionId: string,
  mode: SubmachineDisplayMode,
): StateMachineDocument {
  const next = cloneDocument(doc);
  const region = next.regions.find((r) => r.id === regionId);
  if (!region) throw new Error(`Region not found: ${regionId}`);
  region.displayMode = mode;
  region.collapsed = mode === 'collapsed';
  if (mode === 'collapsed' || mode === 'compact') {
    if (!region.collapsedPosition) {
      region.collapsedPosition = {
        x: region.x + region.width / 2,
        y: region.y + region.height / 2,
      };
    }
    if (region.collapsedRadius === undefined) {
      region.collapsedRadius = DEFAULT_COLLAPSED_RADIUS;
    }
  }
  return next;
}

export function captureLocalLayouts(doc: StateMachineDocument): StateMachineDocument {
  const regionsById = new Map(doc.regions.map((r) => [r.id, r]));
  const nodeById = new Map(doc.nodes.map((n) => [n.id, n]));
  const isInside = (candidateId: string | null, rootId: string): boolean => {
    let cur = candidateId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      if (cur === rootId) return true;
      seen.add(cur);
      cur = regionsById.get(cur)?.parentId ?? null;
    }
    return false;
  };
  return {
    ...doc,
    regions: doc.regions.map((region) => {
      const nodes = Object.fromEntries(
        doc.nodes
          .filter((n) => isInside(n.regionId, region.id))
          .map((n) => [n.id, { x: n.x - region.x, y: n.y - region.y, width: n.width, height: n.height }]),
      );
      const regions = Object.fromEntries(
        doc.regions
          .filter((child) => child.id !== region.id && isInside(child.parentId, region.id))
          .map((child) => [
            child.id,
            { x: child.x - region.x, y: child.y - region.y, width: child.width, height: child.height },
          ]),
      );
      const transitions = Object.fromEntries(
        doc.edges
          .filter((e) => {
            const src = nodeById.get(e.source);
            const tgt = nodeById.get(e.target);
            return Boolean(src && tgt && isInside(src.regionId, region.id) && isInside(tgt.regionId, region.id));
          })
          .map((e) => [e.id, e.waypoints.map((p) => ({ x: p.x - region.x, y: p.y - region.y }))]),
      );
      return {
        ...region,
        submachineId: region.submachineId ?? region.id,
        localLayout: { version: 1 as const, nodes, regions, transitions },
      };
    }),
  };
}

export function addRegion(
  doc: StateMachineDocument,
  region: Omit<RegionNode, 'collapsed'> & { collapsed?: boolean },
) {
  if (!region.id || [...doc.nodes, ...doc.regions].some((r) => r.id === region.id))
    throw Error('Invalid or duplicate region id: ' + region.id);
  if (region.parentId !== null && !doc.regions.some((r) => r.id === region.parentId))
    throw Error('Unknown parent region');
  const next = cloneDocument(doc);
  const created = { collapsed: false, ...structuredClone(region) };
  next.regions.push(created);
  ensureEnclosingRegions(next, doc, created.parentId, created);
  return next;
}

function find<T extends { id: string }>(items: T[], id: string): T {
  const item = items.find((v) => v.id === id);
  if (!item) throw Error('Element not found: ' + id);
  return item;
}

export function updateNodeProperties(
  doc: StateMachineDocument,
  id: string,
  patch: Partial<Omit<StateNode, 'id' | 'regionId' | 'x' | 'y' | 'isUserCreated'>>,
  direction?: LayoutDirection,
) {
  const next = cloneDocument(doc);
  const node = find(next.nodes, id);
  const wasHorizontalBar =
    (node.pseudostateKind === 'fork' || node.pseudostateKind === 'join') && node.width > node.height;
  Object.assign(node, structuredClone(patch));
  if ('umlKind' in patch && node.umlKind !== 'pseudostate') delete node.pseudostateKind;
  if (node.umlKind || node.behaviors || node.internalTransitions || node.submachine) {
    const size = computeUmlNodeSize(node, direction ?? (wasHorizontalBar ? 'TB' : 'LR'));
    if (node.umlKind === 'pseudostate' || node.umlKind === 'final') {
      Object.assign(node, size);
    } else {
      node.width = Math.max(node.width, size.width);
      node.height = Math.max(node.height, size.height);
    }
  }
  if (!attachPort(next, node)) ensureEnclosingRegions(next, doc, node.regionId, node);
  return next;
}

export function updateEdgeProperties(
  doc: StateMachineDocument,
  id: string,
  patch: Partial<Omit<TransitionEdge, 'id' | 'source' | 'target' | 'isUserCreated'>>,
) {
  const next = cloneDocument(doc);
  const edge = find(next.edges, id);
  if (!('sourceText' in patch) && ('triggers' in patch || 'guard' in patch || 'effect' in patch))
    delete edge.sourceText;
  Object.assign(edge, structuredClone(patch));
  return next;
}

export function updateRegionProperties(
  doc: StateMachineDocument,
  id: string,
  patch: Partial<Omit<RegionNode, 'id' | 'parentId' | 'x' | 'y' | 'collapsed'>>,
) {
  const next = cloneDocument(doc);
  const region = find(next.regions, id);
  const { width, height } = region;
  Object.assign(region, structuredClone(patch));
  refreshDividers(next, region, doc);
  if (region.width !== width || region.height !== height) {
    ensureEnclosingRegions(next, doc, region.parentId, region);
  } else if (region.role === 'orthogonal-region') {
    const parent = next.regions.find((r) => r.id === region.parentId);
    if (parent) refreshDividers(next, parent, doc);
  }
  return next;
}

// Legacy graphs can reuse a node ID as an edge ID. Require the selection kind
// in that case so deleting an edge cannot accidentally delete an entire state.
export function removeElement(doc: StateMachineDocument, id: string, kind?: 'node' | 'region' | 'edge') {
  const next = cloneDocument(doc);
  const edge = next.edges.some((e) => e.id === id);
  const node = next.nodes.some((n) => n.id === id);
  const region = next.regions.some((r) => r.id === id);
  if (!kind && edge && (node || region)) throw Error('Ambiguous element id: ' + id);
  if (kind === 'edge' || (!kind && edge)) {
    if (!edge) throw Error('Unknown edge: ' + id);
    next.edges = next.edges.filter((e) => e.id !== id);
    return next;
  }
  if ((!node && !region) || (kind === 'node' && !node) || (kind === 'region' && !region))
    throw Error('Unknown element: ' + id);
  const removed = new Set([id]);
  for (const parent of removed)
    for (const child of next.regions) if (child.parentId === parent) removed.add(child.id);
  for (const n of next.nodes) if (n.regionId && removed.has(n.regionId)) removed.add(n.id);
  const removedRegion = next.regions.find((r) => r.id === id);
  next.nodes = next.nodes.filter((n) => !removed.has(n.id));
  next.regions = next.regions.filter((r) => !removed.has(r.id));
  next.edges = next.edges.filter((e) => !removed.has(e.source) && !removed.has(e.target));
  if (removedRegion) {
    fillRemovedLane(next, removedRegion, doc);
    const parent = next.regions.find((r) => r.id === removedRegion.parentId);
    if (parent) refreshDividers(next, parent, doc);
  }
  return next;
}
