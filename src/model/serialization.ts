import { importSmd } from './smdAdapter';
import { nodeFields, regionFields, edgeFields, point as parsePoint } from './umlFields';
import {
  MAX_DIAGRAM_ZOOM,
  type DiagramViewState,
  type LocalLayoutSnapshot,
  type PresentationState,
  type RegionNode,
  type StateMachineDocument,
  type StateNode,
  type SubmachineDisplayMode,
  type TransitionEdge,
} from '../types/graph';

const DEFAULT_NODE_WIDTH = 120;
const DEFAULT_NODE_HEIGHT = 50;
const DEFAULT_COLLAPSED_RADIUS = 36;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

const DISPLAY_MODES: readonly SubmachineDisplayMode[] = ['expanded', 'collapsed', 'faded', 'hidden', 'compact'];

function parseDisplayMode(value: unknown, context: string): SubmachineDisplayMode | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !DISPLAY_MODES.includes(value as SubmachineDisplayMode)) {
    throw new Error(`Invalid displayMode in ${context}`);
  }
  return value as SubmachineDisplayMode;
}

function parseLocalLayout(raw: unknown, regionId: string): LocalLayoutSnapshot | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw) || raw.version !== 1 || !isRecord(raw.nodes) || !isRecord(raw.regions)) {
    return undefined;
  }
  const rawTransitions = isRecord(raw.transitions)
    ? raw.transitions
    : isRecord(raw.edgeWaypoints)
      ? raw.edgeWaypoints
      : {};
  const parseBoxes = (obj: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(obj).map(([id, b]) => {
        if (
          !isRecord(b) ||
          !isFiniteNumber(b.x) ||
          !isFiniteNumber(b.y) ||
          !isFiniteNumber(b.width) ||
          !isFiniteNumber(b.height)
        ) {
          throw new Error(`Invalid localLayout box ${id} in region ${regionId}`);
        }
        return [id, { x: b.x, y: b.y, width: b.width, height: b.height }];
      }),
    );
  const transitions = Object.fromEntries(
    Object.entries(rawTransitions).map(([id, pts]) => {
      if (!Array.isArray(pts)) throw new Error(`Invalid localLayout transitions ${id} in region ${regionId}`);
      return [id, pts.map((p, idx) => parsePoint(p, `localLayout ${regionId}.${id}[${idx}]`))];
    }),
  );
  return { version: 1, nodes: parseBoxes(raw.nodes), regions: parseBoxes(raw.regions), transitions };
}

function parsePresentation(
  raw: unknown,
  regionIds: Set<string>,
  submachineIds: Set<string>,
): PresentationState | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw) || raw.version !== 1) return undefined;
  const rawViews = isRecord(raw.views) ? raw.views : isRecord(raw.windows) ? raw.windows : null;
  if (!rawViews) return undefined;
  const views: Record<string, DiagramViewState> = {};
  for (const [viewId, value] of Object.entries(rawViews)) {
    if (
      !isRecord(value) ||
      !isRecord(value.viewport) ||
      !isFiniteNumber(value.viewport.x) ||
      !isFiniteNumber(value.viewport.y) ||
      !isFiniteNumber(value.viewport.scale) ||
      value.viewport.scale <= 0 ||
      value.viewport.scale > MAX_DIAGRAM_ZOOM
    ) {
      continue;
    }
    if (value.hierarchyDepth !== 1 && value.hierarchyDepth !== 2 && value.hierarchyDepth !== 3) continue;
    const rawFocus =
      typeof value.focusedSubmachineId === 'string'
        ? value.focusedSubmachineId
        : typeof value.focusRegionId === 'string'
          ? value.focusRegionId
          : undefined;
    const focusedSubmachineId = rawFocus && regionIds.has(rawFocus) ? rawFocus : undefined;
    const rawOverrides = isRecord(value.displayOverrides)
      ? value.displayOverrides
      : isRecord(value.modeOverrides)
        ? value.modeOverrides
        : {};
    const displayOverrides: Record<string, SubmachineDisplayMode> = {};
    for (const [id, mode] of Object.entries(rawOverrides)) {
      if (!regionIds.has(id) && !submachineIds.has(id)) continue;
      const parsed = parseDisplayMode(mode, `presentation.${viewId}.${id}`);
      if (parsed) displayOverrides[id] = parsed;
    }
    views[viewId] = {
      viewport: { x: value.viewport.x, y: value.viewport.y, scale: value.viewport.scale },
      hierarchyDepth: value.hierarchyDepth,
      ...(focusedSubmachineId ? { focusedSubmachineId } : {}),
      showExternalConnections:
        typeof value.showExternalConnections === 'boolean' ? value.showExternalConnections : true,
      displayOverrides,
    };
  }
  const activeKey =
    typeof raw.activeViewId === 'string'
      ? raw.activeViewId
      : typeof raw.activeWindowId === 'string'
        ? raw.activeWindowId
        : undefined;
  return {
    version: 1,
    views,
    ...(activeKey && Object.hasOwn(views, activeKey) ? { activeViewId: activeKey } : {}),
  };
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
    const displayMode = parseDisplayMode(r.displayMode, `region ${r.id}`);
    const localLayout = parseLocalLayout(r.localLayout, r.id);
    return {
      ...regionFields(r),
      id: r.id,
      ...(typeof r.submachineId === 'string' && r.submachineId ? { submachineId: r.submachineId } : {}),
      label: typeof r.label === 'string' ? r.label : undefined,
      parentId,
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      collapsed: r.collapsed,
      ...(displayMode ? { displayMode } : {}),
      ...(localLayout ? { localLayout } : {}),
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
      source: e.source,
      target: e.target,
      label: typeof e.label === 'string' ? e.label : undefined,
      waypoints: e.waypoints.map((wp, wIdx) => parsePoint(wp, `edge ${e.id}.waypoints[${wIdx}]`)),
      ...(e.isUserCreated === undefined ? {} : { isUserCreated: Boolean(e.isUserCreated) }),
    };
  });

  const submachineIds = new Set(regions.map((r) => r.submachineId ?? r.id));
  const presentation = parsePresentation(
    parsed.presentation ?? parsed.navigation,
    regionIds,
    submachineIds,
  );

  return {
    schemaVersion: parsed.schemaVersion,
    layoutApplied: true,
    nodes,
    edges,
    regions,
    ...(presentation ? { presentation } : {}),
    metadata: isRecord(parsed.metadata) ? structuredClone(parsed.metadata) : undefined,
    ...(isRecord(parsed.meta) ? { meta: structuredClone(parsed.meta) as StateMachineDocument['meta'] } : {}),
  };
}
