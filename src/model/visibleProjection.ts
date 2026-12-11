import type {
  Point,
  ProjectionOptions,
  RegionNode,
  StateMachineDocument,
  SubmachineDisplayMode,
  VisibleEdge,
  VisibleGraph,
  VisibleNode,
  VisibleRegion,
} from '../types/graph';
import { getRegionDisplayMode } from './graphModel';
import { proxySize } from './regionGeometry';

const COMPACT_WIDTH = 132;
const COMPACT_HEIGHT = 64;

function parentChain(start: string | null, regions: Map<string, RegionNode>): RegionNode[] {
  const result: RegionNode[] = [];
  const seen = new Set<string>();
  let current = start;
  while (current && !seen.has(current)) {
    seen.add(current);
    const region = regions.get(current);
    if (!region) break;
    result.push(region);
    current = region.parentId;
  }
  return result;
}

function isInside(start: string | null, root: string, regions: Map<string, RegionNode>): boolean {
  return parentChain(start, regions).some((region) => region.id === root);
}

/** Composite nesting depth (orthogonal lanes do not count as an extra submachine level). */
function compositeDepth(region: RegionNode, regions: Map<string, RegionNode>): number {
  const compositeAncestors = parentChain(region.parentId, regions).filter(
    (r) => r.role !== 'orthogonal-region',
  ).length;
  return region.role === 'orthogonal-region' ? Math.max(1, compositeAncestors) : compositeAncestors + 1;
}

function resolveMode(
  region: RegionNode,
  relativeDepth: number,
  options: ProjectionOptions,
): SubmachineDisplayMode {
  if (region.role === 'orthogonal-region') return 'expanded';
  const override =
    options.displayOverrides?.[region.id] ??
    (region.submachineId ? options.displayOverrides?.[region.submachineId] : undefined);
  if (override) return override;
  if (options.hierarchyDepth !== undefined && relativeDepth >= options.hierarchyDepth) {
    return 'collapsed';
  }
  return getRegionDisplayMode(region);
}

function fadeOpacity(
  regionId: string | null,
  regions: Map<string, RegionNode>,
  modes: Map<string, SubmachineDisplayMode>,
  focus?: string,
): number {
  return parentChain(regionId, regions).some(
    (region) => region.id !== focus && modes.get(region.id) === 'faded',
  )
    ? 0.24
    : 1;
}

function hiddenAncestor(
  regionId: string | null,
  regions: Map<string, RegionNode>,
  modes: Map<string, SubmachineDisplayMode>,
  focus?: string,
): RegionNode | null {
  const barriers = parentChain(regionId, regions).filter((region) => {
    if (region.id === focus) return false;
    const mode = modes.get(region.id) ?? 'expanded';
    return mode === 'collapsed' || mode === 'hidden';
  });
  return barriers.at(-1) ?? null;
}

function endpointProxy(
  regionId: string | null,
  otherRegionId: string | null,
  endpointId: string,
  regions: Map<string, RegionNode>,
  modes: Map<string, SubmachineDisplayMode>,
  focus?: string,
): string {
  const chain = parentChain(regionId, regions).filter((region) => region.id !== focus);
  const barrier = chain
    .filter((region) => {
      const mode = modes.get(region.id);
      return (
        mode === 'collapsed' ||
        mode === 'hidden' ||
        (mode === 'compact' && !isInside(otherRegionId, region.id, regions))
      );
    })
    .at(-1);
  return barrier?.id ?? endpointId;
}

function makeCollapsedProxy(region: RegionNode, opacity: number): VisibleNode {
  const { radius, width, height } = proxySize(region);
  const center = region.collapsedPosition ?? {
    x: region.x + region.width / 2,
    y: region.y + region.height / 2,
  };
  return {
    id: region.id,
    label: region.anonymous ? '' : region.label,
    kind: 'collapsed-region',
    displayMode: 'collapsed',
    x: center.x - width / 2,
    y: center.y - radius,
    width,
    height,
    anonymous: region.anonymous,
    behaviors: structuredClone(region.behaviors),
    internalTransitions: structuredClone(region.internalTransitions),
    radius,
    regionId: region.parentId,
    sourceRegionId: region.id,
    opacity,
  };
}

function makeCompactProxy(region: RegionNode, opacity: number): VisibleNode {
  const center = region.collapsedPosition ?? {
    x: region.x + region.width / 2,
    y: region.y + region.height / 2,
  };
  return {
    id: region.id,
    label: region.anonymous ? '' : (region.label ?? region.submachineId ?? region.id),
    kind: 'compact-region',
    displayMode: 'compact',
    x: center.x - COMPACT_WIDTH / 2,
    y: center.y - COMPACT_HEIGHT / 2,
    width: COMPACT_WIDTH,
    height: COMPACT_HEIGHT,
    anonymous: region.anonymous,
    regionId: region.parentId,
    sourceRegionId: region.id,
    opacity,
  };
}

function compactTransform(source: VisibleRegion, target: VisibleNode) {
  const pad = 5 * (target.coordinateTransform?.scale ?? 1);
  const scale = Math.max(
    Number.EPSILON,
    Math.min(
      Math.max(Number.EPSILON, target.width - pad * 2) / Math.max(Number.EPSILON, source.width),
      Math.max(Number.EPSILON, target.height - pad * 2) / Math.max(Number.EPSILON, source.height),
    ),
  );
  return {
    scale,
    x: target.x + (target.width - source.width * scale) / 2 - source.x * scale,
    y: target.y + (target.height - source.height * scale) / 2 - source.y * scale,
  };
}

function projectCompactContents(
  doc: StateMachineDocument,
  graph: VisibleGraph,
  modes: Map<string, SubmachineDisplayMode>,
  regions: Map<string, RegionNode>,
  focus?: string,
): void {
  const compactRegions = doc.regions
    .filter((region) => modes.get(region.id) === 'compact' && region.id !== focus)
    .sort((a, b) => compositeDepth(a, regions) - compositeDepth(b, regions));
  if (compactRegions.length === 0) return;

  const sourceEdges = new Map(doc.edges.map((edge) => [edge.id, edge]));
  const sourceNodes = new Map(doc.nodes.map((node) => [node.id, node]));

  for (const region of compactRegions) {
    const visibleRegion = graph.regions.find((item) => item.id === region.id);
    const target = graph.nodes.find((item) => item.id === region.id && item.kind === 'compact-region');
    if (!visibleRegion || !target) continue;
    const matrix = compactTransform(visibleRegion, target);
    const transformPoint = (point: Point): Point => ({
      x: point.x * matrix.scale + matrix.x,
      y: point.y * matrix.scale + matrix.y,
    });

    for (const node of graph.nodes) {
      if (node.id !== region.id && isInside(node.regionId, region.id, regions)) {
        const topLeft = transformPoint(node);
        node.x = topLeft.x;
        node.y = topLeft.y;
        node.width *= matrix.scale;
        node.height *= matrix.scale;
        if (node.radius !== undefined) node.radius *= matrix.scale;
        const prev = node.coordinateTransform ?? { scale: 1, x: 0, y: 0 };
        node.coordinateTransform = {
          scale: matrix.scale * prev.scale,
          x: matrix.scale * prev.x + matrix.x,
          y: matrix.scale * prev.y + matrix.y,
        };
      }
    }

    for (const child of graph.regions) {
      if (child.id !== region.id && isInside(child.parentId, region.id, regions)) {
        const topLeft = transformPoint(child);
        child.x = topLeft.x;
        child.y = topLeft.y;
        child.width *= matrix.scale;
        child.height *= matrix.scale;
        if (child.separatorSegments) {
          child.separatorSegments = child.separatorSegments.map(([a, b]) => [
            transformPoint(a),
            transformPoint(b),
          ]);
        }
        const prev = child.coordinateTransform ?? { scale: 1, x: 0, y: 0 };
        child.coordinateTransform = {
          scale: matrix.scale * prev.scale,
          x: matrix.scale * prev.x + matrix.x,
          y: matrix.scale * prev.y + matrix.y,
        };
      }
    }

    for (const edge of graph.edges) {
      const orig = sourceEdges.get(edge.id);
      if (!orig) continue;
      const srcRegion = sourceNodes.get(orig.source)?.regionId ?? (regions.has(orig.source) ? orig.source : null);
      const tgtRegion = sourceNodes.get(orig.target)?.regionId ?? (regions.has(orig.target) ? orig.target : null);
      if (!isInside(srcRegion, region.id, regions) || !isInside(tgtRegion, region.id, regions)) continue;
      edge.waypoints = edge.waypoints.map(transformPoint);
      if (edge.labelOffset) {
        edge.labelOffset = {
          x: edge.labelOffset.x * matrix.scale,
          y: edge.labelOffset.y * matrix.scale,
        };
      }
      const prev = edge.coordinateTransform ?? { scale: 1, x: 0, y: 0 };
      edge.coordinateTransform = {
        scale: matrix.scale * prev.scale,
        x: matrix.scale * prev.x + matrix.x,
        y: matrix.scale * prev.y + matrix.y,
      };
    }
  }

  graph.regions = graph.regions.filter((region) => region.displayMode !== 'compact');
}

function addPeripheralConnections(
  doc: StateMachineDocument,
  focusId: string,
  includeExternal: boolean,
  regions: Map<string, RegionNode>,
  modes: Map<string, SubmachineDisplayMode>,
  graph: VisibleGraph,
): void {
  if (!includeExternal) return;
  const root = regions.get(focusId);
  if (!root) return;
  const nodeById = new Map(doc.nodes.map((node) => [node.id, node]));

  let inSlot = 0;
  let outSlot = 0;
  for (const edge of doc.edges) {
    const srcNode = nodeById.get(edge.source);
    const tgtNode = nodeById.get(edge.target);
    const srcRegion = srcNode ? srcNode.regionId : regions.has(edge.source) ? edge.source : null;
    const tgtRegion = tgtNode ? tgtNode.regionId : regions.has(edge.target) ? edge.target : null;
    if ((!srcNode && !regions.has(edge.source)) || (!tgtNode && !regions.has(edge.target))) continue;

    const srcIn = isInside(srcRegion, focusId, regions);
    const tgtIn = isInside(tgtRegion, focusId, regions);
    if (srcIn === tgtIn) continue;

    const direction: 'incoming' | 'outgoing' = tgtIn ? 'incoming' : 'outgoing';
    const externalId = direction === 'incoming' ? edge.source : edge.target;
    const internalId = direction === 'incoming' ? edge.target : edge.source;
    const externalLabel =
      (direction === 'incoming' ? srcNode?.label ?? regions.get(edge.source)?.label : tgtNode?.label ?? regions.get(edge.target)?.label) ??
      externalId;
    const slot = direction === 'incoming' ? inSlot++ : outSlot++;
    const placeholderId = `external:${focusId}:${edge.id}`;

    graph.nodes.push({
      id: placeholderId,
      label: `${direction === 'incoming' ? 'From' : 'To'} ${externalLabel}`,
      kind: 'external-placeholder',
      x: direction === 'incoming' ? root.x - 160 : root.x + root.width + 40,
      y: root.y + 28 + slot * 54,
      width: 124,
      height: 38,
      regionId: root.parentId,
      external: {
        originalExternalStateId: externalId,
        originalTransitionId: edge.id,
        internalEndpointId: internalId,
        direction,
        containingSubmachineId: root.submachineId ?? root.id,
      },
    });

    const internalDisplay = endpointProxy(
      direction === 'incoming' ? tgtRegion : srcRegion,
      direction === 'incoming' ? srcRegion : tgtRegion,
      internalId,
      regions,
      modes,
      focusId,
    );

    graph.edges.push({
      id: `peripheral:${edge.id}`,
      originalSource: edge.source,
      originalTarget: edge.target,
      displaySource: direction === 'incoming' ? placeholderId : internalDisplay,
      displayTarget: direction === 'incoming' ? internalDisplay : placeholderId,
      label: edge.label,
      triggers: edge.triggers,
      guard: edge.guard,
      effect: edge.effect,
      waypoints: [],
      isRedirected: true,
      isPeripheral: true,
    });
  }
}

/**
 * Pure projection from UnderlyingGraph (StateMachineDocument) to VisibleGraph.
 *
 * Preserves Stage 2 UML composite/orthogonal semantics while supporting DE hierarchical
 * display modes (expanded, collapsed, faded, hidden, recursive compact), depth 1/2/3,
 * and focused submachine windows with optional external connection placeholders.
 */
export function projectVisibleGraph(
  doc: StateMachineDocument,
  options: ProjectionOptions = {},
): VisibleGraph {
  const regionMap = new Map<string, RegionNode>(doc.regions.map((r) => [r.id, r]));
  const nodeMap = new Map(doc.nodes.map((n) => [n.id, n]));

  const focus = options.focusedSubmachineId;
  if (focus && !regionMap.has(focus)) {
    throw new Error(`Unknown focused submachine: ${focus}`);
  }
  const focusDepth = focus ? compositeDepth(regionMap.get(focus)!, regionMap) : 0;

  const modes = new Map<string, SubmachineDisplayMode>();
  for (const region of doc.regions) {
    if (focus && region.id === focus) {
      modes.set(region.id, 'expanded');
      continue;
    }
    if (focus && !isInside(region.parentId, focus, regionMap)) {
      modes.set(region.id, 'collapsed');
      continue;
    }
    const relDepth = Math.max(1, compositeDepth(region, regionMap) - focusDepth);
    modes.set(region.id, resolveMode(region, relDepth, options));
  }

  const inFocus = (regionId: string | null) => !focus || isInside(regionId, focus, regionMap);

  const visibleRegions: VisibleRegion[] = [];
  const visibleNodes: VisibleNode[] = [];

  for (const region of doc.regions) {
    if (focus && (region.id === focus || !isInside(region.parentId, focus, regionMap))) {
      continue;
    }
    if (hiddenAncestor(region.parentId, regionMap, modes, focus)) {
      continue;
    }

    const mode = modes.get(region.id) ?? 'expanded';
    const opacity = fadeOpacity(region.parentId, regionMap, modes, focus);

    if (mode === 'collapsed') {
      visibleNodes.push(makeCollapsedProxy(region, opacity));
    } else if (mode === 'compact') {
      visibleNodes.push(makeCompactProxy(region, opacity));
    }

    if (mode !== 'collapsed') {
      const { collapsed, collapsedRadius, collapsedPosition, localLayout, ...view } = region;
      visibleRegions.push({
        ...structuredClone(view),
        role: view.role ?? 'composite',
        displayMode: mode,
        opacity,
      });
    }

    if (mode === 'hidden') {
      visibleNodes.push({
        id: region.id,
        label: region.anonymous ? '' : region.label,
        kind: 'boundary-proxy',
        displayMode: 'hidden',
        x: region.x,
        y: region.y,
        width: region.width,
        height: region.height,
        regionId: region.parentId,
        sourceRegionId: region.id,
        opacity: 0,
      });
    }
  }

  for (const node of doc.nodes) {
    if (!inFocus(node.regionId) || hiddenAncestor(node.regionId, regionMap, modes, focus)) {
      continue;
    }
    visibleNodes.push({
      ...structuredClone(node),
      kind: 'state',
      opacity: fadeOpacity(node.regionId, regionMap, modes, focus),
    });
  }

  const visibleEdges: VisibleEdge[] = [];
  for (const edge of doc.edges) {
    const srcNode = nodeMap.get(edge.source);
    const tgtNode = nodeMap.get(edge.target);
    if ((!srcNode && !regionMap.has(edge.source)) || (!tgtNode && !regionMap.has(edge.target))) continue;

    const srcRegion = srcNode ? srcNode.regionId : edge.source;
    const tgtRegion = tgtNode ? tgtNode.regionId : edge.target;
    if (!inFocus(srcRegion) || !inFocus(tgtRegion)) continue;

    const srcHidden = hiddenAncestor(srcRegion, regionMap, modes, focus);
    const tgtHidden = hiddenAncestor(tgtRegion, regionMap, modes, focus);
    if (
      srcHidden &&
      tgtHidden &&
      srcHidden.id === tgtHidden.id &&
      !(edge.source === srcHidden.id && edge.target === srcHidden.id)
    ) {
      continue;
    }

    const displaySource = endpointProxy(srcRegion, tgtRegion, edge.source, regionMap, modes, focus);
    const displayTarget = endpointProxy(tgtRegion, srcRegion, edge.target, regionMap, modes, focus);
    const isRedirected = Boolean(
      srcHidden || tgtHidden || displaySource !== edge.source || displayTarget !== edge.target,
    );

    const { source, target, ...view } = structuredClone(edge);
    if (isRedirected) {
      view.waypoints = [];
      delete view.labelOffset;
    }

    visibleEdges.push({
      ...view,
      originalSource: source,
      originalTarget: target,
      displaySource,
      displayTarget,
      isRedirected,
      opacity: Math.min(
        fadeOpacity(srcRegion, regionMap, modes, focus),
        fadeOpacity(tgtRegion, regionMap, modes, focus),
      ),
    });
  }

  const graph: VisibleGraph = {
    nodes: visibleNodes,
    edges: visibleEdges,
    regions: visibleRegions,
  };

  if (focus) {
    addPeripheralConnections(
      doc,
      focus,
      options.showExternalConnections ?? true,
      regionMap,
      modes,
      graph,
    );
  }
  projectCompactContents(doc, graph, modes, regionMap, focus);
  return graph;
}
