import type {
  Point, ProjectionOptions, RegionNode, StateMachineDocument,
  SubmachineDisplayMode, VisibleGraph, VisibleNode,
} from '../types/graph';
import { proxySize } from './regionGeometry';

type Transform = NonNullable<VisibleNode['coordinateTransform']>;
type Box = Point & { width: number; height: number };
interface Scope {
  /** Only ancestors within the current window, outermost first. */
  path: string[];
  barrier?: string;
  transform?: Transform;
  opacity: number;
}

export function projectPoint(p: Point, t?: Transform): Point {
  return t ? { x: p.x * t.scale + t.x, y: p.y * t.scale + t.y } : { x: p.x, y: p.y };
}

export function unprojectPoint(p: Point, t?: Transform): Point {
  return t ? { x: (p.x - t.x) / t.scale, y: (p.y - t.y) / t.scale } : p;
}

function projectBox(box: Box, t?: Transform) {
  const scale = t?.scale ?? 1;
  return { ...projectPoint(box, t), width: box.width * scale, height: box.height * scale, coordinateTransform: t };
}

function proxyBox(region: RegionNode, transform?: Transform) {
  const center = region.collapsedPosition ?? { x: region.x + region.width / 2, y: region.y + region.height / 2 };
  return projectBox({ x: center.x - 60, y: center.y - 25, width: 120, height: 50 }, transform);
}

// The target is already in window world coordinates. This maps model geometry
// directly into it, so descendants need only one transform, even at great depth.
function compactTransform(region: RegionNode, target: ReturnType<typeof proxyBox>): Transform {
  const parentScale = target.coordinateTransform?.scale ?? 1;
  const scale = parentScale * Math.min(112 / Math.max(1, region.width), 42 / Math.max(1, region.height));
  return {
    scale,
    x: target.x + (target.width - region.width * scale) / 2 - region.x * scale,
    y: target.y + (target.height - region.height * scale) / 2 - region.y * scale,
  };
}

export function displayMode(region: RegionNode, depth: number, options: ProjectionOptions): SubmachineDisplayMode {
  const overrides = options.displayOverrides;
  for (const id of [region.id, region.submachineId]) {
    if (id && overrides && Object.hasOwn(overrides, id)) return overrides[id];
  }
  return region.role !== 'orthogonal-region' && options.hierarchyDepth && depth >= options.hierarchyDepth
    ? 'collapsed'
    : region.displayMode ?? (region.collapsed ? 'collapsed' : 'expanded');
}

function uniqueId(base: string, taken: Set<string>) {
  let id = base;
  while (taken.has(id)) id += ':';
  taken.add(id);
  return id;
}

/** Derive a view without touching the semantic graph, geometry or layout engine. */
export function projectVisibleGraph(doc: StateMachineDocument, options: ProjectionOptions = {}): VisibleGraph {
  const graph: VisibleGraph = { nodes: [], edges: [], regions: [] };
  const rootId = options.focusedSubmachineId ?? null;
  const root = doc.regions.find(r => r.id === rootId);
  if (rootId !== null && !root) throw new Error(`Unknown focused submachine: ${rootId}`);
  const byId = new Map(doc.regions.map(region => [region.id, region]));
  const children = new Map<string | null, RegionNode[]>();
  for (const region of doc.regions) {
    const list = children.get(region.parentId) ?? [];
    list.push(region);
    children.set(region.parentId, list);
  }

  // Start traversal *at* the chosen region. Its enclosing windows' barriers,
  // fades and compact transforms must never hide or scale this window.
  const scopes = new Map<string | null, Scope>([[rootId, { path: [], opacity: 1 }]]);
  const modes = new Map<string, SubmachineDisplayMode>();
  for (const [parentId, parent] of scopes) {
    for (const region of children.get(parentId) ?? []) {
      const { id } = region;
      if (scopes.has(id)) throw new Error(`Cyclic hierarchy at ${id}`);
      if (parent.barrier) {
        scopes.set(id, parent);
        continue;
      }
      const path = [...parent.path, id];
      const depth = path.filter(key => byId.get(key)?.role !== 'orthogonal-region').length;
      const mode = displayMode(region, depth, options);
      modes.set(id, mode);
      const common = { id, label: region.anonymous ? '' : region.label ?? region.submachineId, displayMode: mode, opacity: parent.opacity };
      let transform = parent.transform;
      if (mode === 'collapsed' || mode === 'compact') {
        const rectangularProxy = mode === 'compact' || region.submachineId !== undefined;
        const { radius, width, height } = proxySize(region);
        const center = region.collapsedPosition ?? { x: region.x + region.width / 2, y: region.y + region.height / 2 };
        const box = rectangularProxy ? proxyBox(region, parent.transform)
          : projectBox({ x: center.x - width / 2, y: center.y - height / 2, width, height }, parent.transform);
        if (mode === 'compact') transform = compactTransform(region, box);
        graph.nodes.push({ ...common, ...box, rectangularProxy, behaviors: region.behaviors,
          internalTransitions: region.internalTransitions, anonymous: region.anonymous,
          radius: rectangularProxy ? undefined : radius * (parent.transform?.scale ?? 1), sourceRegionId: id, regionId: parentId,
          kind: mode === 'compact' ? 'compact-region' : 'collapsed-region',
          contentsTransform: mode === 'compact' ? transform : undefined });
      } else {
        const box = projectBox(region, parent.transform);
        graph.regions.push({ ...common, ...box, parentId, hierarchical: region.submachineId !== undefined, role: region.role ?? 'composite',
          anonymous: region.anonymous, behaviors: region.behaviors, internalTransitions: region.internalTransitions,
          separatorSegments: region.separatorSegments?.map(([a, b]) => [projectPoint(a, transform), projectPoint(b, transform)]) });
        if (mode === 'hidden') graph.nodes.push({ ...common, ...box, kind: 'boundary-proxy',
          regionId: parentId, sourceRegionId: id, opacity: 0 });
      }
      scopes.set(id, { path, transform, opacity: mode === 'faded' ? 0.24 : parent.opacity,
        barrier: mode === 'collapsed' || mode === 'hidden' ? id : undefined });
    }
  }

  const nodes = new Map(doc.nodes.map(n => [n.id, n]));
  for (const node of doc.nodes) {
    const scope = scopes.get(node.regionId);
    if (!scope || scope.barrier) continue;
    graph.nodes.push({ ...node, ...projectBox(node, scope.transform), kind: 'state', opacity: scope.opacity });
  }

  // Compact regions own their crossing edges. Internal edges use the transform
  // and fade of the deepest scope shared by their two endpoints.
  const endpoint = (node: { id: string }, scope: Scope, commonDepth: number) => {
    for (let i = commonDepth; i < scope.path.length; i++) {
      const id = scope.path[i];
      if (modes.get(id) === 'compact') return id;
    }
    return scope.barrier ?? node.id;
  };
  const nodeIds = new Set([...nodes.keys(), ...byId.keys()]);
  if (root && doc.edges.some(edge => edge.source === root.id || edge.target === root.id)) graph.nodes.push({ ...projectBox(root), id: root.id, regionId: root.parentId,
    kind: 'boundary-proxy', opacity: 0 });
  const edgeIds = new Set(doc.edges.map(e => e.id));
  const sides: Record<'incoming' | 'outgoing', VisibleNode[]> = { incoming: [], outgoing: [] };
  for (const edge of doc.edges) {
    const source = nodes.get(edge.source) ?? byId.get(edge.source);
    const target = nodes.get(edge.target) ?? byId.get(edge.target);
    if (!source || !target) continue;
    const a = scopes.get('regionId' in source ? source.regionId : source.id);
    const b = scopes.get('regionId' in target ? target.regionId : target.id);
    const { source: originalSource, target: originalTarget, ...fields } = edge;
    const original = { ...fields, originalSource, originalTarget };
    if (!a || !b) {
      if (!root || (!a && !b) || options.showExternalConnections === false) continue;
      const direction = a ? 'outgoing' : 'incoming';
      const outside = a ? target : source;
      const inside = a ? source : target;
      const internalId = endpoint(inside, (a ?? b)!, 0);
      const id = uniqueId(`external:${root.id}:${edge.id}`, nodeIds);
      const placeholder: VisibleNode = {
        id, kind: 'external-placeholder', label: `${a ? 'To' : 'From'} ${outside.label ?? outside.id}`,
        x: a ? root.x + root.width + 52 : root.x - 172, y: 0, width: 120, height: 38, regionId: root.parentId,
        external: { originalExternalStateId: outside.id, originalTransitionId: edge.id,
          internalEndpointId: inside.id, direction, containingSubmachineId: root.submachineId ?? root.id },
      };
      sides[direction].push(placeholder);
      graph.nodes.push(placeholder);
      graph.edges.push({ ...original, id: uniqueId(`peripheral:${edge.id}`, edgeIds), isPeripheral: true,
        displaySource: a ? internalId : id, displayTarget: a ? id : internalId, waypoints: [], labelPosition: undefined, labelOffset: undefined, isRedirected: true });
      continue;
    }
    if (a.barrier && a.barrier === b.barrier &&
      !(edge.source === a.barrier && edge.target === b.barrier)) continue;
    let depth = 0;
    while (depth < a.path.length && a.path[depth] === b.path[depth]) depth++;
    const shared = scopes.get(depth ? a.path[depth - 1] : rootId)!;
    const displaySource = endpoint(source, a, depth);
    const displayTarget = endpoint(target, b, depth);
    const isRedirected = displaySource !== edge.source || displayTarget !== edge.target || Boolean(a.barrier || b.barrier);
    graph.edges.push({
      ...original, id: edge.id, displaySource, displayTarget, isRedirected,
      isUserCreated: edge.isUserCreated, coordinateTransform: shared.transform, opacity: shared.opacity,
      labelOffset: !isRedirected && edge.labelOffset
        ? { x: edge.labelOffset.x * (shared.transform?.scale ?? 1), y: edge.labelOffset.y * (shared.transform?.scale ?? 1) }
        : undefined,
      labelPosition: !isRedirected && edge.labelPosition ? projectPoint(edge.labelPosition, shared.transform) : undefined,
      waypoints: isRedirected ? [] : edge.waypoints.map(p => projectPoint(p, shared.transform)),
    });
  }
  if (root) for (const side of Object.values(sides)) {
    side.forEach((node, i) => {
      node.y = root.y + (root.height - node.height) / 2 + (i - (side.length - 1) / 2) * 60;
    });
  }
  return structuredClone(graph);
}
