/** Pure drawing geometry: no React, no document mutation. */
import {
  MAX_DIAGRAM_ZOOM,
  type Point,
  type VisibleEdge,
  type VisibleGraph,
  type VisibleNode,
  type VisibleRegion,
} from '../types/graph';
import {
  clampPointToBarOutline,
  clipToUmlOutline,
  computeEdgeLabelBox,
  formatTransitionLabel,
  type ClipShape,
} from './umlGeometry';

/** screen = world * scale + (x, y) */
export interface Viewport {
  x: number;
  y: number;
  scale: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DrawnEdge {
  edge: VisibleEdge;
  /** Bend points as drawn (a self-loop without any gets a default loop). */
  waypoints: Point[];
  /** Full polyline: source outline, bends, target outline. */
  points: Point[];
  /** Formatted multiline transition label lines (omitted when label is empty). */
  labelLines?: string[];
  /** World-space bounding box of the white-backed transition label. */
  labelBox?: Box;
}

const MIN_FIT_SCALE = 0.02;
const MAX_SCALE = MAX_DIAGRAM_ZOOM;
const SELF_LOOP_HEIGHT = 36;

// (x, y) is the top-left corner for states and regions, and for a collapsed
// circle the top-left of its bounding box. The shared types do not say so;
// Member A's model uses this convention.
export function boxCenter(box: Box): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

export function boxContains(box: Box, point: Point): boolean {
  return point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;
}

export function screenToWorld(view: Viewport, point: Point): Point {
  return { x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale };
}

/** Zoom while the world point under `anchor` (screen coordinates) stays put. */
export function zoomAt(view: Viewport, anchor: Point, factor: number): Viewport {
  const minScale = Math.min(MIN_FIT_SCALE, view.scale);
  const scale = Math.min(MAX_SCALE, Math.max(minScale, view.scale * factor));
  const world = screenToWorld(view, anchor);
  return { scale, x: anchor.x - world.x * scale, y: anchor.y - world.y * scale };
}

/** Center the boxes in a width × height canvas, shrinking (never enlarging) to fit. */
export function fitViewport(boxes: Box[], width: number, height: number, padding = 48): Viewport {
  if (boxes.length === 0 || width <= 0 || height <= 0) return { x: 0, y: 0, scale: 1 };
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const contentWidth = Math.max(1, Math.max(...boxes.map((box) => box.x + box.width)) - left);
  const contentHeight = Math.max(1, Math.max(...boxes.map((box) => box.y + box.height)) - top);
  const scale = Math.max(
    MIN_FIT_SCALE,
    Math.min(1, (width - padding * 2) / contentWidth, (height - padding * 2) / contentHeight),
  );
  return {
    scale,
    x: (width - contentWidth * scale) / 2 - left * scale,
    y: (height - contentHeight * scale) / 2 - top * scale,
  };
}

function toClipShape(target: VisibleNode | VisibleRegion): ClipShape {
  if ('kind' in target) {
    return {
      x: target.x,
      y: target.y,
      width: target.width,
      height: target.height,
      kind: target.kind,
      radius: target.radius,
      umlKind: target.umlKind,
      pseudostateKind: target.pseudostateKind,
    };
  }
  return {
    x: target.x,
    y: target.y,
    width: target.width,
    height: target.height,
    role: target.role,
    isComposite: target.role !== 'orthogonal-region',
  };
}

function isBarNode(target: VisibleNode | VisibleRegion): boolean {
  return (
    'kind' in target &&
    target.kind === 'state' &&
    target.umlKind === 'pseudostate' &&
    (target.pseudostateKind === 'fork' || target.pseudostateKind === 'join')
  );
}

/** Where the line from the shape's center towards `toward` leaves the shape's drawn outline. */
export function clipToOutline(target: VisibleNode | VisibleRegion, toward: Point): Point {
  return clipToUmlOutline(toClipShape(target), toward);
}

export function selfLoopWaypoints(node: Box): Point[] {
  const y = node.y - SELF_LOOP_HEIGHT;
  return [
    { x: node.x + node.width * 0.2, y },
    { x: node.x + node.width * 0.8, y },
  ];
}

/** Midpoint of a–b pushed sideways. Swapping a and b pushes to the other side. */
export function bentMidpoint(a: Point, b: Point, offset: number): Point {
  const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return {
    x: (a.x + b.x) / 2 - ((b.y - a.y) / length) * offset,
    y: (a.y + b.y) / 2 + ((b.x - a.x) / length) * offset,
  };
}

const LANE_SPACING = 28;

type EndpointTarget = VisibleNode | VisibleRegion;

// Collapsing can put several straight edges on the same two shapes, hiding all
// but one. Give each a bend that is drawn only: the data is left alone.
function fanOutRedirected(edges: VisibleEdge[], endpoints: Map<string, EndpointTarget>): Map<string, Point> {
  const groups = new Map<string, VisibleEdge[]>();
  for (const edge of edges) {
    if (!edge.isRedirected || edge.waypoints.length > 0) continue;
    const key = JSON.stringify([edge.displaySource, edge.displayTarget].sort());
    groups.set(key, [...(groups.get(key) ?? []), edge]);
  }
  const bends = new Map<string, Point>();
  for (const [key, group] of groups) {
    // Measure from the same end for every edge, whichever way each one points.
    const [a, b] = (JSON.parse(key) as string[]).map((id) => endpoints.get(id));
    if (group.length < 2 || !a || !b) continue;
    group.forEach((edge, i) => {
      const offset = (i - (group.length - 1) / 2) * LANE_SPACING;
      bends.set(edge.id, bentMidpoint(boxCenter(a), boxCenter(b), offset));
    });
  }
  return bends;
}

export function drawEdges(graph: VisibleGraph): DrawnEdge[] {
  const endpoints = new Map<string, EndpointTarget>();
  for (const region of graph.regions) endpoints.set(region.id, region);
  for (const node of graph.nodes) endpoints.set(node.id, node);
  const laneBends = fanOutRedirected(graph.edges, endpoints);
  return graph.edges.flatMap((edge) => {
    const source = endpoints.get(edge.displaySource);
    const target = endpoints.get(edge.displayTarget);
    if (!source || !target) return [];
    const waypoints =
      edge.waypoints.length === 0 && source === target ? selfLoopWaypoints(source) : edge.waypoints;
    const laneBend = laneBends.get(edge.id);
    const path = laneBend ? [laneBend] : waypoints;
    const start =
      path.length > 0 && isBarNode(source)
        ? clampPointToBarOutline(source, path[0])
        : clipToOutline(source, path[0] ?? boxCenter(target));
    const end =
      path.length > 0 && isBarNode(target)
        ? clampPointToBarOutline(target, path[path.length - 1])
        : clipToOutline(target, path[path.length - 1] ?? boxCenter(source));
    const points = [start, ...path, end];
    const labelText = formatTransitionLabel(edge);
    const labelLayout = labelText ? computeEdgeLabelBox(points, labelText, edge.labelOffset) : null;
    if (labelLayout) {
      return [{ edge, waypoints, points, labelLines: labelLayout.lines, labelBox: labelLayout.box }];
    }
    return [{ edge, waypoints, points }];
  });
}

/** Everything "fit to view" has to show: the shapes, arrows along bends, and edge labels. */
export function contentBoxes(graph: VisibleGraph): Box[] {
  const edgeBoxes = drawEdges(graph).flatMap(({ points, labelBox }) => [
    ...points.map(({ x, y }) => ({ x, y, width: 0, height: 0 })),
    ...(labelBox ? [labelBox] : []),
  ]);
  return [...graph.nodes, ...graph.regions, ...edgeBoxes];
}

export function polylinePath(points: Point[]): string {
  return points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`).join(' ');
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/**
 * Index of the polyline segment closest to `point`. For an edge polyline this is
 * also the position in `waypoints` where a new bend at `point` belongs.
 */
export function nearestSegmentIndex(points: Point[], point: Point): number {
  let best = 0;
  let bestDistance = Infinity;
  for (let i = 0; i + 1 < points.length; i++) {
    const distance = distanceToSegment(point, points[i], points[i + 1]);
    if (distance < bestDistance) {
      best = i;
      bestDistance = distance;
    }
  }
  return best;
}

/** Distance from `point` to the rectangular outline of `box`. */
export function distanceToBoxBoundary(box: Box, point: Point): number {
  const tl = { x: box.x, y: box.y };
  const tr = { x: box.x + box.width, y: box.y };
  const br = { x: box.x + box.width, y: box.y + box.height };
  const bl = { x: box.x, y: box.y + box.height };
  return Math.min(
    distanceToSegment(point, tl, tr),
    distanceToSegment(point, tr, br),
    distanceToSegment(point, br, bl),
    distanceToSegment(point, bl, tl),
  );
}

/** Finds the closest visible composite region boundary within `tolerance` world units. */
export function nearestRegionBoundary(
  regions: VisibleRegion[],
  point: Point,
  tolerance: number,
): VisibleRegion | null {
  let nearest: VisibleRegion | null = null;
  let nearestDistance = tolerance;
  for (const region of regions) {
    if (region.role === 'orthogonal-region') continue;
    if (region.displayMode === 'compact' || region.displayMode === 'collapsed') continue;
    const distance = distanceToBoxBoundary(region, point);
    if (distance <= nearestDistance) {
      nearest = region;
      nearestDistance = distance;
    }
  }
  return nearest;
}
