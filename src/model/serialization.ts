import { MAX_DIAGRAM_ZOOM } from '../types/graph';
import type { DiagramViewState, LocalLayoutSnapshot, PresentationState, SubmachineDisplayMode } from '../types/graph';
import { importSmd } from './smdAdapter';
import { nodeFields, regionFields, edgeFields, point as parsePoint } from './umlFields';
import type { RegionNode, StateMachineDocument, StateNode, TransitionEdge } from '../types/graph';

const DEFAULT_NODE_WIDTH = 120;
const DEFAULT_NODE_HEIGHT = 50;
const DEFAULT_COLLAPSED_RADIUS = 36;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

const DISPLAY_MODES: SubmachineDisplayMode[] = ['expanded', 'collapsed', 'faded', 'hidden', 'compact'];

function parseDisplayMode(value: unknown, context: string): SubmachineDisplayMode | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !DISPLAY_MODES.includes(value as SubmachineDisplayMode)) {
    throw new Error(`Invalid display mode in ${context}`);
  }
  return value as SubmachineDisplayMode;
}

function parseLocalLayout(raw: unknown, regionId: string): RegionNode['localLayout'] {
  if (raw === undefined) return undefined;
  const bends = isRecord(raw) ? raw.transitions ?? raw.edgeWaypoints : undefined;
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.nodes) || !isRecord(raw.regions) || !isRecord(bends)) {
    throw new Error(`Invalid localLayout for region ${regionId}`);
  }
  const parseBoxes = (value: Record<string, unknown>, label: string) => Object.fromEntries(Object.entries(value).map(([id, rawBox]) => {
    if (!isRecord(rawBox) || !isFiniteNumber(rawBox.x) || !isFiniteNumber(rawBox.y) || !isFiniteNumber(rawBox.width) || !isFiniteNumber(rawBox.height) || rawBox.width < 0 || rawBox.height < 0) {
      throw new Error(`Invalid localLayout ${label} geometry for ${id} in region ${regionId}`);
    }
    return [id, { x: rawBox.x, y: rawBox.y, width: rawBox.width, height: rawBox.height }];
  }));
  const transitions = Object.fromEntries(Object.entries(bends).map(([id, points]) => {
    if (!Array.isArray(points)) throw new Error(`Invalid localLayout transition ${id} in region ${regionId}`);
    return [id, points.map((point, index) => parsePoint(point, `localLayout ${regionId}.${id}[${index}]`))];
  }));
  return { version: 1, nodes: parseBoxes(raw.nodes, 'node'), regions: parseBoxes(raw.regions, 'region'), transitions };
}

// The parallel D&E implementation (acaeb68) also wrote schema 1.0. Normalize
// its additive fields at the import boundary and run the same validation.
function migrateNavigation(raw: unknown): unknown {
  if (!isRecord(raw) || !isRecord(raw.windows)) return raw;
  const views = Object.fromEntries(Object.entries(raw.windows).map(([id, view]) => [
    id, isRecord(view) ? { ...view, focusedSubmachineId: view.focusRegionId ?? undefined, displayOverrides: view.modeOverrides } : view,
  ]));
  return { version: raw.version, views, activeViewId: raw.activeWindowId };
}

function parsePresentation(raw: unknown, regionIds: Set<string>, submachineIds: Set<string>): PresentationState | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.views)) throw new Error('Invalid presentation state');
  const views: Record<string, DiagramViewState> = Object.create(null);
  for (const [viewId, value] of Object.entries(raw.views)) {
    if (!isRecord(value) || !isRecord(value.viewport) || !isFiniteNumber(value.viewport.x) || !isFiniteNumber(value.viewport.y) || !isFiniteNumber(value.viewport.scale) || value.viewport.scale <= 0 || value.viewport.scale > MAX_DIAGRAM_ZOOM) {
      throw new Error(`Invalid viewport for view ${viewId}`);
    }
    if (![1, 2, 3].includes(value.hierarchyDepth as number) || typeof value.showExternalConnections !== 'boolean' || !isRecord(value.displayOverrides)) {
      throw new Error(`Invalid view settings for ${viewId}`);
    }
    const focusedSubmachineId = typeof value.focusedSubmachineId === 'string' ? value.focusedSubmachineId : undefined;
    if (focusedSubmachineId && !regionIds.has(focusedSubmachineId)) throw new Error(`Unknown focused submachine ${focusedSubmachineId}`);
    const displayOverrides: Record<string, SubmachineDisplayMode> = Object.create(null);
    for (const [id, mode] of Object.entries(value.displayOverrides)) {
      if (!regionIds.has(id) && !submachineIds.has(id)) throw new Error(`Unknown submachine override ${id}`);
      const parsedMode = parseDisplayMode(mode, `view ${viewId}.${id}`);
      if (!parsedMode) throw new Error(`Invalid submachine override ${id}`);
      displayOverrides[id] = parsedMode;
    }
    views[viewId] = {
      viewport: { x: value.viewport.x, y: value.viewport.y, scale: value.viewport.scale },
      hierarchyDepth: value.hierarchyDepth as 1 | 2 | 3,
      focusedSubmachineId,
      showExternalConnections: value.showExternalConnections,
      displayOverrides,
    };
  }
  return { version: 1, views, ...(typeof raw.activeViewId === 'string' && Object.hasOwn(views, raw.activeViewId) ? { activeViewId: raw.activeViewId } : {}) };
}

function assertNoRegionCycles(regions: RegionNode[]): void {
  const parentMap = new Map<string, string | null>(regions.map((r) => [r.id, r.parentId]));
  for (const r of regions) {
    const seen = new Set<string>([r.id]);
    let cur = r.parentId;
    while (cur !== null) {
      if (seen.has(cur)) {
        throw new Error(`Cyclic region hierarchy detected involving region: ${r.id}`);
      }
      seen.add(cur);
      cur = parentMap.get(cur) ?? null;
    }
  }
}

/**
 * Imports an external state machine graph structure (from upstream groups) into
 * our normalized Underlying Graph. Marks layoutApplied: false so the editor
 * runs automatic layout on first open.
 */
export function importExternalGraph(rawJson: unknown): StateMachineDocument {
  const parsed: unknown = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;

  if (isRecord(parsed) && parsed.schemaVersion === '0.1.0-draft') return importSmd(parsed);
  if (isRecord(parsed) && parsed.layoutApplied === true && parsed.schemaVersion !== undefined)
    return loadSavedDocument(parsed);
  if (!isRecord(parsed) || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) {
    throw new Error('Invalid ExternalGraphInput: must contain nodes[] and edges[]');
  }

  const rawRegions = Array.isArray(parsed.regions) ? parsed.regions : [];
  const childToRegion = new Map<string, string>();
  const regionIds = new Set<string>();

  for (const r of rawRegions) {
    if (!isRecord(r) || typeof r.id !== 'string' || !r.id) {
      throw new Error('Invalid region entry: missing string id');
    }
    if (regionIds.has(r.id)) {
      throw new Error(`Duplicate region id: ${r.id}`);
    }
    regionIds.add(r.id);

    if (Array.isArray(r.children)) {
      for (const childId of r.children) {
        if (typeof childId !== 'string' || !childId) {
          throw new Error(`Region ${r.id} contains invalid child id`);
        }
        const existingOwner = childToRegion.get(childId);
        if (existingOwner !== undefined) {
          throw new Error(
            `Child id ${childId} is listed multiple times in regions (${existingOwner} and ${r.id})`,
          );
        }
        childToRegion.set(childId, r.id);
      }
    }
  }

  // Validate node IDs and node/region ID collisions BEFORE resolving region parents,
  // so a node sharing an ID with a region always reports the ID collision directly.
  const nodeIds = new Set<string>();
  for (const n of parsed.nodes) {
    if (!isRecord(n) || typeof n.id !== 'string' || !n.id) {
      throw new Error('Invalid node entry: missing string id');
    }
    if (nodeIds.has(n.id)) {
      throw new Error(`Duplicate node id: ${n.id}`);
    }
    if (regionIds.has(n.id)) {
      throw new Error(`Node id collides with region id: ${n.id}`);
    }
    nodeIds.add(n.id);
  }

  // Validate every child referenced in regions[].children exists as a node or region.
  for (const [childId, ownerRegionId] of childToRegion.entries()) {
    if (!nodeIds.has(childId) && !regionIds.has(childId)) {
      throw new Error(`Region ${ownerRegionId} lists unknown child id: ${childId}`);
    }
  }

  const regions: RegionNode[] = rawRegions.map((r) => {
    const rec = r as Record<string, unknown>;
    const id = rec.id as string;
    const explicitParent =
      typeof rec.parentId === 'string' ? rec.parentId : typeof rec.parent === 'string' ? rec.parent : null;
    const inferredParent = childToRegion.get(id) ?? null;
    if (explicitParent !== null && inferredParent !== null && explicitParent !== inferredParent) {
      throw new Error(
        `Conflicting parent for region ${id}: parent=${explicitParent} vs children of ${inferredParent}`,
      );
    }
    const parentId = explicitParent ?? inferredParent;

    if (parentId !== null && !regionIds.has(parentId)) {
      throw new Error(`Region ${id} references unknown parent region: ${parentId}`);
    }

    return {
      ...regionFields(rec),
      ...(typeof rec.submachineId === 'string' && rec.submachineId ? { submachineId: rec.submachineId } : {}),
      ...(rec.displayMode !== undefined ? { displayMode: parseDisplayMode(rec.displayMode, id) } : {}),
      id,
      label: typeof rec.label === 'string' ? rec.label : rec.anonymous ? '' : id,
      parentId,
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      collapsed: false,
      collapsedRadius: DEFAULT_COLLAPSED_RADIUS,
    };
  });

  assertNoRegionCycles(regions);

  const nodes: StateNode[] = parsed.nodes.map((n) => {
    const rec = n as Record<string, unknown>;
    const id = rec.id as string;

    const explicitRegion = typeof rec.regionId === 'string' ? rec.regionId : null;
    const inferredRegion = childToRegion.get(id) ?? null;
    if (explicitRegion !== null && inferredRegion !== null && explicitRegion !== inferredRegion) {
      throw new Error(
        `Conflicting region for node ${id}: regionId=${explicitRegion} vs children of ${inferredRegion}`,
      );
    }
    const regionId = explicitRegion ?? inferredRegion;

    if (regionId !== null && !regionIds.has(regionId)) {
      throw new Error(`Node ${id} references unknown region: ${regionId}`);
    }

    return {
      ...nodeFields(rec),
      id,
      label: typeof rec.label === 'string' ? rec.label : rec.anonymous || rec.umlKind !== undefined ? '' : id,
      x: 0,
      y: 0,
      width: isFiniteNumber(rec.width) && rec.width > 0 ? rec.width : DEFAULT_NODE_WIDTH,
      height: isFiniteNumber(rec.height) && rec.height > 0 ? rec.height : DEFAULT_NODE_HEIGHT,
      regionId,
      isUserCreated: false,
    };
  });

  const explicitEdgeIds = new Set<string>();
  for (const e of parsed.edges) {
    if (isRecord(e) && typeof e.id === 'string' && e.id) {
      if (explicitEdgeIds.has(e.id)) {
        throw new Error(`Duplicate edge id: ${e.id}`);
      }
      explicitEdgeIds.add(e.id);
    }
  }

  const edgeIds = new Set<string>(explicitEdgeIds);
  let nextAutoEdgeIndex = 1;
  const edges: TransitionEdge[] = parsed.edges.map((e, index) => {
    if (!isRecord(e) || typeof e.source !== 'string' || typeof e.target !== 'string') {
      throw new Error(`Invalid edge at index ${index}: missing source or target`);
    }
    if (!nodeIds.has(e.source) && !regionIds.has(e.source)) {
      throw new Error(`Edge at index ${index} references unknown source node: ${e.source}`);
    }
    if (!nodeIds.has(e.target) && !regionIds.has(e.target)) {
      throw new Error(`Edge at index ${index} references unknown target node: ${e.target}`);
    }

    let id: string;
    if (typeof e.id === 'string' && e.id) {
      id = e.id;
    } else {
      do {
        id = `e_${nextAutoEdgeIndex++}`;
      } while (edgeIds.has(id));
      edgeIds.add(id);
    }

    return {
      id,
      ...edgeFields(e),
      ...(e.labelPosition !== undefined ? { labelPosition: parsePoint(e.labelPosition, 'edge labelPosition') } : {}),
      source: e.source,
      target: e.target,
      label: typeof e.label === 'string' ? e.label : undefined,
      waypoints: [],
      isUserCreated: false,
    };
  });

  return {
    schemaVersion: '1.1',
    layoutApplied: false,
    nodes,
    edges,
    regions,
    metadata: isRecord(parsed.metadata) ? structuredClone(parsed.metadata) : undefined,
    ...(isRecord(parsed.meta) ? { meta: structuredClone(parsed.meta) as StateMachineDocument['meta'] } : {}),
  };
}

/** Snapshot D&E submachines from the current Stage 2 geometry when saving. */
function snapshotRegions(doc: StateMachineDocument): RegionNode[] {
  if (!doc.regions.some(region => region.submachineId || region.localLayout)) return doc.regions;
  const regionsById = new Map(doc.regions.map((region) => [region.id, region]));
  const layouts = new Map<string, LocalLayoutSnapshot>(doc.regions.map(r => [r.id, {
    version: 1 as const,
    nodes: Object.create(null),
    regions: Object.create(null),
    transitions: Object.create(null),
  }]));
  // Visit actual ancestors only. The previous nested scans searched the entire
  // node list twice per edge per region on each pointer move.
  const chains = new Map<string | null, RegionNode[]>([[null, []]]);
  function chain(id: string | null): RegionNode[] {
    const cached = chains.get(id);
    if (cached) return cached;
    const result: RegionNode[] = [];
    const seen = new Set<string>();
    let next = id;
    while (next && !seen.has(next)) {
      seen.add(next);
      const parent = regionsById.get(next);
      if (!parent) break;
      result.push(parent);
      next = parent.parentId;
    }
    chains.set(id, result);
    return result;
  }
  function relative(box: StateNode | RegionNode, owner: RegionNode) {
    return { x: box.x - owner.x, y: box.y - owner.y, width: box.width, height: box.height };
  }
  for (const region of doc.regions) {
    for (const owner of chain(region.parentId)) layouts.get(owner.id)!.regions[region.id] = relative(region, owner);
  }
  const owners = new Map([
    ...doc.nodes.map(node => [node.id, chain(node.regionId)] as const),
    ...doc.regions.map(region => [region.id, chain(region.id)] as const),
  ]);
  for (const node of doc.nodes) {
    for (const owner of owners.get(node.id)!) layouts.get(owner.id)!.nodes[node.id] = relative(node, owner);
  }
  for (const edge of doc.edges) {
    const source = owners.get(edge.source) ?? [];
    const target = owners.get(edge.target) ?? [];
    for (let i = 1; i <= Math.min(source.length, target.length); i++) {
      const owner = source[source.length - i];
      if (owner !== target[target.length - i]) break;
      layouts.get(owner.id)!.transitions[edge.id] = edge.waypoints.map(p => ({ x: p.x - owner.x, y: p.y - owner.y }));
    }
  }
  return doc.regions.map(region => region.submachineId || region.localLayout
    ? { ...region, localLayout: layouts.get(region.id)! } : region);
}

/**
 * Serializes the complete StateMachineDocument (including layout positions,
 * sizes, manual waypoints, region hierarchy, collapsed states, and user-created elements).
 * Includes Stage 2 unified `format` and `version` header fields while staying 100% compatible with v1.1.
 */
export function exportDocument(doc: StateMachineDocument): string {
  return JSON.stringify(
    {
      format: 'state-machine-diagram',
      version: 2,
      ...doc,
      regions: snapshotRegions(doc),
      schemaVersion: '1.1',
      layoutApplied: true,
    },
    null,
    2,
  );
}

/**
 * Loads and validates a previously saved StateMachineDocument JSON.
 *
 * CRITICAL REQUIREMENT: Restores exact coordinates, waypoints, collapsed states,
 * and user-created elements WITHOUT invoking automatic layout.
 */
export function loadSavedDocument(rawJson: string | unknown): StateMachineDocument {
  const parsed: unknown = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;

  if (!isRecord(parsed)) {
    throw new Error('Invalid saved document: expected JSON object');
  }
  if (parsed.schemaVersion !== '1.0' && parsed.schemaVersion !== '1.1') {
    throw new Error(`Unsupported schemaVersion: ${String(parsed.schemaVersion)}`);
  }
  if (!Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges) || !Array.isArray(parsed.regions)) {
    throw new Error('Invalid saved document: nodes, edges, and regions must be arrays');
  }

  const regionIds = new Set<string>();
  const regions: RegionNode[] = parsed.regions.map((r, idx) => {
    if (!isRecord(r) || typeof r.id !== 'string' || !r.id) {
      throw new Error(`Invalid region at index ${idx}`);
    }
    if (regionIds.has(r.id)) {
      throw new Error(`Duplicate region id: ${r.id}`);
    }
    regionIds.add(r.id);

    if (
      !isFiniteNumber(r.x) ||
      !isFiniteNumber(r.y) ||
      !isFiniteNumber(r.width) ||
      !isFiniteNumber(r.height) ||
      r.width < 0 ||
      r.height < 0 ||
      typeof r.collapsed !== 'boolean'
    ) {
      throw new Error(`Invalid geometry or collapsed flag on region ${r.id}`);
    }
    if (r.collapsedRadius !== undefined && (!isFiniteNumber(r.collapsedRadius) || r.collapsedRadius <= 0)) {
      throw new Error(`Invalid collapsedRadius on region ${r.id}`);
    }

    const parentId = typeof r.parentId === 'string' ? r.parentId : null;
    return {
      ...regionFields(r),
      ...(typeof r.submachineId === 'string' && r.submachineId ? { submachineId: r.submachineId } : {}),
      ...(r.displayMode !== undefined ? { displayMode: parseDisplayMode(r.displayMode, r.id) } : {}),
      ...(r.localLayout !== undefined ? { localLayout: parseLocalLayout(r.localLayout, r.id) } : {}),
      id: r.id,
      label: typeof r.label === 'string' ? r.label : undefined,
      parentId,
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      collapsed: r.collapsed,
      collapsedPosition: r.collapsedPosition
        ? parsePoint(r.collapsedPosition, `region ${r.id}.collapsedPosition`)
        : undefined,
      ...(isFiniteNumber(r.collapsedRadius) ? { collapsedRadius: r.collapsedRadius } : {}),
    };
  });

  for (const r of regions) {
    if (r.parentId !== null && !regionIds.has(r.parentId)) {
      throw new Error(`Region ${r.id} references unknown parentId: ${r.parentId}`);
    }
  }

  assertNoRegionCycles(regions);

  const nodeIds = new Set<string>();
  const nodes: StateNode[] = parsed.nodes.map((n, idx) => {
    if (!isRecord(n) || typeof n.id !== 'string' || !n.id) {
      throw new Error(`Invalid node at index ${idx}`);
    }
    if (nodeIds.has(n.id)) {
      throw new Error(`Duplicate node id: ${n.id}`);
    }
    if (regionIds.has(n.id)) {
      throw new Error(`Node id collides with region id: ${n.id}`);
    }
    nodeIds.add(n.id);

    if (
      !isFiniteNumber(n.x) ||
      !isFiniteNumber(n.y) ||
      !isFiniteNumber(n.width) ||
      !isFiniteNumber(n.height) ||
      n.width <= 0 ||
      n.height <= 0
    ) {
      throw new Error(`Invalid geometry on node ${n.id}`);
    }

    const regionId = typeof n.regionId === 'string' ? n.regionId : null;
    if (regionId !== null && !regionIds.has(regionId)) {
      throw new Error(`Node ${n.id} references unknown regionId: ${regionId}`);
    }

    return {
      ...nodeFields(n),
      id: n.id,
      label: typeof n.label === 'string' ? n.label : undefined,
      x: n.x,
      y: n.y,
      width: n.width,
      height: n.height,
      regionId,
      ...(n.isUserCreated === undefined ? {} : { isUserCreated: Boolean(n.isUserCreated) }),
    };
  });

  const edgeIds = new Set<string>();
  const edges: TransitionEdge[] = parsed.edges.map((e, idx) => {
    if (
      !isRecord(e) ||
      typeof e.id !== 'string' ||
      !e.id ||
      typeof e.source !== 'string' ||
      typeof e.target !== 'string' ||
      !Array.isArray(e.waypoints)
    ) {
      throw new Error(`Invalid edge at index ${idx}`);
    }
    if (edgeIds.has(e.id)) {
      throw new Error(`Duplicate edge id: ${e.id}`);
    }
    edgeIds.add(e.id);
    if (
      (!nodeIds.has(e.source) && !regionIds.has(e.source)) ||
      (!nodeIds.has(e.target) && !regionIds.has(e.target))
    ) {
      throw new Error(`Edge ${e.id} references unknown source/target node`);
    }

    return {
      id: e.id,
      ...edgeFields(e),
      ...(e.labelPosition !== undefined ? { labelPosition: parsePoint(e.labelPosition, 'edge labelPosition') } : {}),
      source: e.source,
      target: e.target,
      label: typeof e.label === 'string' ? e.label : undefined,
      waypoints: e.waypoints.map((wp, wIdx) => parsePoint(wp, `edge ${e.id}.waypoints[${wIdx}]`)),
      ...(e.isUserCreated === undefined ? {} : { isUserCreated: Boolean(e.isUserCreated) }),
    };
  });

  const presentation = parsePresentation(parsed.presentation ?? migrateNavigation(parsed.navigation),
    regionIds, new Set(regions.map(region => region.submachineId ?? region.id)));
  return {
    ...(presentation ? { presentation } : {}),
    schemaVersion: parsed.schemaVersion,
    layoutApplied: true,
    nodes,
    edges,
    regions,
    metadata: isRecord(parsed.metadata) ? structuredClone(parsed.metadata) : undefined,
    ...(isRecord(parsed.meta) ? { meta: structuredClone(parsed.meta) as StateMachineDocument['meta'] } : {}),
  };
}
