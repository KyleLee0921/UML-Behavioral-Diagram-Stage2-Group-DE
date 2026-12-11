/**
 * Pure UML 2.5 geometry, sizing, outline clipping, text formatting, and edge label avoidance.
 * Zero React or DOM dependencies so layout, geometry, model, and SVG layers share exact coordinates.
 */
import type {
  InternalTransition,
  LayoutDirection,
  Point,
  PseudostateKind,
  RegionNode,
  RegionRole,
  StateBehaviors,
  StateNode,
  TransitionEdge,
  UmlVertexKind,
} from '../types/graph';

export interface RectBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type UmlShapeKind =
  | 'state'
  | 'submachine'
  | 'composite'
  | 'orthogonal-region'
  | 'collapsed-region'
  | 'final'
  | PseudostateKind;

export interface ClipShape extends RectBox {
  kind?: 'state' | 'collapsed-region' | 'compact-region' | 'boundary-proxy' | 'external-placeholder';
  radius?: number;
  umlKind?: UmlVertexKind;
  pseudostateKind?: PseudostateKind;
  role?: RegionRole;
  isComposite?: boolean;
}

export interface EdgeLabelLayout {
  lines: string[];
  box: RectBox;
  defaultOrigin: Point;
}

const EPSILON = 1e-7;
const COMBINING_RE = /^\p{M}$/u;

export function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xa000 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x2fffd) ||
    (cp >= 0x30000 && cp <= 0x3fffd)
  );
}

export function isCombiningMark(ch: string): boolean {
  return COMBINING_RE.test(ch);
}

export function textWidth(text: string, fontSize = 12): number {
  let width = 0;
  for (const ch of text) {
    if (isCombiningMark(ch)) continue;
    const cp = ch.codePointAt(0) ?? 0;
    width += isWideCodePoint(cp) ? fontSize : fontSize * 0.62;
  }
  return width;
}

export function wrapTextLines(value: string, limit = 68): string[] {
  const maxCols = Math.max(1, Math.floor(limit));
  const result: string[] = [];
  for (const rawLine of value.split('\n')) {
    if (rawLine.length === 0) {
      result.push('');
      continue;
    }
    const chars = [...rawLine];
    if (chars.length <= maxCols) {
      result.push(rawLine);
      continue;
    }
    const words = rawLine.trim().length > 0 ? rawLine.split(/( +)/) : [rawLine];
    let current = '';
    for (const token of words) {
      if (token.length === 0) continue;
      const curChars = [...current];
      const tokChars = [...token];
      if (curChars.length + tokChars.length <= maxCols) {
        current += token;
        continue;
      }
      if (current.length > 0) {
        const trimmed = current.replace(/ +$/, '');
        if (trimmed.length > 0) result.push(trimmed);
        current = '';
      }
      if (/^ +$/.test(token)) continue;
      if (tokChars.length <= maxCols) {
        current = token;
      } else {
        for (let i = 0; i < tokChars.length; i += maxCols) {
          const chunk = tokChars.slice(i, i + maxCols).join('');
          if (i + maxCols < tokChars.length) {
            result.push(chunk);
          } else {
            current = chunk;
          }
        }
      }
    }
    if (current.length > 0) {
      result.push(current.replace(/ +$/, ''));
    }
  }
  return result.length > 0 ? result : [''];
}

export function formatVertexTitle(
  node: Pick<StateNode, 'id' | 'label' | 'umlKind' | 'pseudostateKind' | 'submachine' | 'anonymous'>,
): string {
  if (node.anonymous === true) return '';
  const base = node.umlKind !== undefined ? (node.label ?? '') : (node.label ?? node.id);
  if (node.umlKind === 'submachine' && node.submachine?.displayName) {
    return base ? `${base}: ${node.submachine.displayName}` : `: ${node.submachine.displayName}`;
  }
  return base;
}

const BEHAVIOR_SPEC: Array<{ key: keyof StateBehaviors; prefix: string; suffix: string }> = [
  { key: 'entry', prefix: 'entry / ', suffix: '' },
  { key: 'do', prefix: 'do / ', suffix: '' },
  { key: 'exit', prefix: 'exit / ', suffix: '' },
  { key: 'defer', prefix: 'defer ', suffix: '' },
  { key: 'invariant', prefix: '{ ', suffix: ' }' },
];

export function formatBehaviorLines(behaviors?: StateBehaviors): string[] {
  if (!behaviors) return [];
  const lines: string[] = [];
  for (const { key, prefix, suffix } of BEHAVIOR_SPEC) {
    const raw = behaviors[key];
    if (raw === undefined) continue;
    const items = Array.isArray(raw) ? raw : [raw];
    items.forEach((item, index) => {
      const lead = index === 0 ? prefix : '  ';
      lines.push(...wrapTextLines(`${lead}${item}${suffix}`));
    });
  }
  return lines;
}

export function formatTransitionLabel(
  edge: Pick<TransitionEdge, 'label' | 'triggers' | 'guard' | 'effect' | 'sourceText'>,
  options?: { preferSource?: boolean },
): string {
  const preferSource = options?.preferSource ?? true;
  if (preferSource && edge.sourceText !== undefined && edge.sourceText !== '') {
    return edge.sourceText;
  }
  const triggerPart = edge.triggers?.filter(Boolean).join(', ') ?? '';
  const guardPart = edge.guard ? `[${edge.guard}]` : '';
  const effectPart = edge.effect ? `/ ${edge.effect}` : '';
  const composed = [triggerPart, guardPart, effectPart].filter(Boolean).join(' ');
  if (composed) return composed;
  return edge.sourceText ?? edge.label ?? '';
}

export function formatInternalTransitionLines(internalTransitions?: InternalTransition[]): string[] {
  if (!internalTransitions?.length) return [];
  const lines: string[] = [];
  for (const tr of internalTransitions) {
    const label = formatTransitionLabel(tr, { preferSource: false });
    if (label.trim()) {
      lines.push(...wrapTextLines(label));
    }
  }
  return lines;
}

export function formatCompartmentLines(entity: {
  behaviors?: StateBehaviors;
  internalTransitions?: InternalTransition[];
}): string[] {
  return [...formatBehaviorLines(entity.behaviors), ...formatInternalTransitionLines(entity.internalTransitions)];
}

export function resolveShapeKind(entity: {
  kind?: 'state' | 'collapsed-region' | 'compact-region' | 'boundary-proxy' | 'external-placeholder';
  umlKind?: UmlVertexKind;
  pseudostateKind?: PseudostateKind;
  role?: RegionRole;
  isComposite?: boolean;
}): UmlShapeKind {
  if (entity.kind === 'collapsed-region') return 'collapsed-region';
  if (entity.role === 'orthogonal-region') return 'orthogonal-region';
  if (entity.role === 'composite' || entity.isComposite) return 'composite';
  if (entity.umlKind === 'pseudostate') return entity.pseudostateKind ?? 'initial';
  if (entity.umlKind) return entity.umlKind;
  return 'state';
}

export function computeLabelSize(text: string, fontSize = 12): { width: number; height: number } {
  const lines = wrapTextLines(text);
  const maxWidth = Math.max(0, ...lines.map((line) => textWidth(line, fontSize)));
  return {
    width: Math.max(20, maxWidth + 14),
    height: 14 * lines.length + 6,
  };
}

export function computeUmlNodeSize(
  node: Pick<
    StateNode,
    'id' | 'label' | 'umlKind' | 'pseudostateKind' | 'behaviors' | 'submachine' | 'internalTransitions' | 'anonymous'
  >,
  direction: LayoutDirection = 'LR',
): { width: number; height: number } {
  const kind = resolveShapeKind(node);
  if (
    kind === 'initial' ||
    kind === 'final' ||
    kind === 'choice' ||
    kind === 'shallowHistory' ||
    kind === 'deepHistory' ||
    kind === 'terminate'
  ) {
    return { width: 24, height: 24 };
  }
  if (kind === 'entryPoint' || kind === 'exitPoint') {
    return { width: 18, height: 18 };
  }
  if (kind === 'junction') {
    return { width: 14, height: 14 };
  }
  if (kind === 'fork' || kind === 'join') {
    return direction === 'LR' ? { width: 14, height: 48 } : { width: 48, height: 14 };
  }

  const title = formatVertexTitle(node);
  const labelSize = title ? computeLabelSize(title, 12) : { width: 0, height: 0 };
  const bLines = formatBehaviorLines(node.behaviors);
  const iLines = formatInternalTransitionLines(node.internalTransitions);
  const compLines = [...bLines, ...iLines];
  const behaviorW = compLines.length > 0 ? Math.max(...compLines.map((line) => textWidth(line, 9.5) + 20)) : 0;
  const extraDividerGap = bLines.length > 0 && iLines.length > 0 ? 8 : 0;
  const compHeight = compLines.length > 0 ? compLines.length * 13 + 14 : 0;

  return {
    width: Math.max(100, labelSize.width, behaviorW),
    height: Math.max(48, labelSize.height + 16 + compHeight + extraDividerGap),
  };
}

export function normalizeNodeSizeForLayout(
  node: StateNode,
  direction: LayoutDirection,
): { width: number; height: number } {
  if (node.umlKind === 'pseudostate' || node.umlKind === 'final') {
    return computeUmlNodeSize(node, direction);
  }
  const hasUmlKind = node.umlKind !== undefined;
  const hasBehaviors = Boolean(node.behaviors && formatBehaviorLines(node.behaviors).length > 0);
  const hasInternals = Boolean(node.internalTransitions && node.internalTransitions.length > 0);
  const hasSubmachine = Boolean(node.submachine);
  // Preserve explicit legacy/imported node dimensions (e.g. 30x25, 40x30, 220x75) when no UML metadata demands expansion.
  if (node.width > 0 && node.height > 0 && !hasUmlKind && !hasBehaviors && !hasInternals && !hasSubmachine) {
    return { width: node.width, height: node.height };
  }
  const computed = computeUmlNodeSize(node, direction);
  return {
    width: Math.max(node.width, computed.width),
    height: Math.max(node.height, computed.height),
  };
}

export function computeCompositeHeaderHeight(
  region: Pick<RegionNode, 'label' | 'anonymous' | 'behaviors' | 'internalTransitions'>,
): number {
  const bLines = formatBehaviorLines(region.behaviors);
  const iLines = formatInternalTransitionLines(region.internalTransitions);
  const compLines = [...bLines, ...iLines];
  if (compLines.length === 0) return 0;

  const titleText = region.anonymous ? '' : (region.label ?? '');
  const titleH = titleText ? computeLabelSize(titleText, 12).height : 20;
  const extraDividerGap = bLines.length > 0 && iLines.length > 0 ? 8 : 0;
  return 34 + 13 * compLines.length + extraDividerGap + Math.max(0, titleH - 20);
}

export function computeRegionLabelBox(
  region: Pick<
    RegionNode,
    'x' | 'y' | 'width' | 'height' | 'label' | 'anonymous' | 'role' | 'separatorSegments'
  >,
): RectBox | null {
  if (region.anonymous || !region.label?.trim()) return null;
  const fontSize = region.role === 'orthogonal-region' ? 11 : 12;
  const { width, height } = computeLabelSize(region.label, fontSize);
  if (
    region.role === 'orthogonal-region' &&
    region.separatorSegments &&
    region.separatorSegments.length >= 2
  ) {
    const [first, second] = region.separatorSegments;
    const cx = (first[1].x + second[0].x) / 2;
    const cy = (first[1].y + second[0].y) / 2;
    return {
      x: cx - width / 2,
      y: cy - height / 2,
      width,
      height,
    };
  }
  return {
    x: region.x + region.width / 2 - width / 2,
    y: region.y - height / 2,
    width,
    height,
  };
}

export function computeNodeLabelBox(
  node: Pick<
    StateNode,
    'id' | 'x' | 'y' | 'width' | 'height' | 'label' | 'umlKind' | 'pseudostateKind' | 'submachine' | 'anonymous'
  >,
): RectBox | null {
  if (node.umlKind !== 'pseudostate' && node.umlKind !== 'final') return null;
  if (node.anonymous || !node.label?.trim()) return null;
  const { width, height } = computeLabelSize(node.label, 11);
  return {
    x: node.x + node.width / 2 - width / 2,
    y: node.y + node.height + 4,
    width,
    height,
  };
}

export function barBounds(box: RectBox): RectBox {
  if (box.width >= box.height) {
    const thickness =
      box.height <= 16
        ? Math.min(box.height, Math.max(6, box.height * 0.5))
        : Math.min(box.height, Math.max(4, box.height * 0.24));
    return {
      x: box.x,
      y: box.y + (box.height - thickness) / 2,
      width: box.width,
      height: thickness,
    };
  }
  const thickness =
    box.width <= 16
      ? Math.min(box.width, Math.max(6, box.width * 0.5))
      : Math.min(box.width, Math.max(4, box.width * 0.24));
  return {
    x: box.x + (box.width - thickness) / 2,
    y: box.y,
    width: thickness,
    height: box.height,
  };
}

export function cornerRadius(box: RectBox, composite = false): number {
  return Math.min(composite ? 10 : 9, box.width / 2, box.height / 2);
}

function clipRayToRect(box: RectBox, toward: Point): Point {
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };
  const hw = box.width / 2;
  const hh = box.height / 2;
  const tx = dx !== 0 ? hw / Math.abs(dx) : Infinity;
  const ty = dy !== 0 ? hh / Math.abs(dy) : Infinity;
  const t = Math.min(tx, ty);
  if (!Number.isFinite(t) || t >= 1) return { x: cx, y: cy };
  return { x: cx + dx * t, y: cy + dy * t };
}

export function clipToUmlOutline(shape: ClipShape, toward: Point): Point {
  const cx = shape.x + shape.width / 2;
  const cy = shape.y + shape.height / 2;
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };

  const kind = resolveShapeKind(shape);
  if (kind === 'terminate') {
    return { x: cx, y: cy };
  }

  if (kind === 'collapsed-region') {
    const r = shape.radius ?? shape.width / 2;
    const dist = Math.hypot(dx, dy);
    if (dist <= r) return { x: cx, y: cy };
    return { x: cx + (dx * r) / dist, y: cy + (dy * r) / dist };
  }

  if (
    kind === 'initial' ||
    kind === 'final' ||
    kind === 'junction' ||
    kind === 'shallowHistory' ||
    kind === 'deepHistory' ||
    kind === 'entryPoint' ||
    kind === 'exitPoint'
  ) {
    const r = Math.min(shape.width, shape.height) * (kind === 'final' ? 0.48 : 0.5);
    const dist = Math.hypot(dx, dy);
    if (dist <= r) return { x: cx, y: cy };
    return { x: cx + (dx * r) / dist, y: cy + (dy * r) / dist };
  }

  if (kind === 'choice') {
    const hw = shape.width / 2;
    const hh = shape.height / 2;
    const denom = (hw > 0 ? Math.abs(dx) / hw : 0) + (hh > 0 ? Math.abs(dy) / hh : 0);
    const t = denom > 0 ? 1 / denom : Infinity;
    if (!Number.isFinite(t) || t >= 1) return { x: cx, y: cy };
    return { x: cx + dx * t, y: cy + dy * t };
  }

  if (kind === 'fork' || kind === 'join') {
    return clipRayToRect(barBounds(shape), toward);
  }

  // Rounded rectangle: state, submachine, composite, orthogonal-region
  const hw = shape.width / 2;
  const hh = shape.height / 2;
  const rx = cornerRadius(shape, kind === 'composite' || Boolean(shape.isComposite));
  const tx = dx !== 0 ? hw / Math.abs(dx) : Infinity;
  const ty = dy !== 0 ? hh / Math.abs(dy) : Infinity;
  const tRect = Math.min(tx, ty);
  if (!Number.isFinite(tRect)) return { x: cx, y: cy };

  const px = tRect * dx;
  const py = tRect * dy;
  if (rx > 0 && Math.abs(px) > hw - rx + 1e-9 && Math.abs(py) > hh - rx + 1e-9) {
    const ox = Math.sign(dx) * (hw - rx);
    const oy = Math.sign(dy) * (hh - rx);
    const a = dx * dx + dy * dy;
    const b = -2 * (dx * ox + dy * oy);
    const c = ox * ox + oy * oy - rx * rx;
    const disc = Math.max(0, b * b - 4 * a * c);
    const tArc = (-b + Math.sqrt(disc)) / (2 * a);
    if (tArc >= 1) return { x: cx, y: cy };
    return { x: cx + dx * tArc, y: cy + dy * tArc };
  }

  return tRect >= 1 ? { x: cx, y: cy } : { x: cx + px, y: cy + py };
}

export function clampPointToBarOutline(box: RectBox, toward: Point): Point {
  const bar = barBounds(box);
  const cx = bar.x + bar.width / 2;
  const cy = bar.y + bar.height / 2;
  if (box.height > box.width) {
    // Vertical bar (LR)
    const x = toward.x >= cx ? bar.x + bar.width : bar.x;
    const yMin = Math.min(bar.y + bar.height, bar.y + 1);
    const yMax = Math.max(bar.y, bar.y + bar.height - 1);
    const y = Math.max(yMin, Math.min(yMax, toward.y));
    return { x, y };
  }
  // Horizontal bar (TB)
  const y = toward.y >= cy ? bar.y + bar.height : bar.y;
  const xMin = Math.min(bar.x + bar.width, bar.x + 1);
  const xMax = Math.max(bar.x, bar.x + bar.width - 1);
  const x = Math.max(xMin, Math.min(xMax, toward.x));
  return { x, y };
}

export function boxesOverlap(a: RectBox, b: RectBox, eps = EPSILON): boolean {
  return (
    a.x < b.x + b.width - eps &&
    b.x < a.x + a.width - eps &&
    a.y < b.y + b.height - eps &&
    b.y < a.y + a.height - eps
  );
}

export function overlapArea(a: RectBox, b: RectBox): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

export function strokeBox(a: Point, b: Point, margin = 1): RectBox {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x: x - margin,
    y: y - margin,
    width: Math.abs(a.x - b.x) + 2 * margin,
    height: Math.abs(a.y - b.y) + 2 * margin,
  };
}

export function outlineBoxes(box: RectBox, margin = 1): RectBox[] {
  const r = box.x + box.width;
  const b = box.y + box.height;
  const corners: Point[] = [
    { x: box.x, y: box.y },
    { x: r, y: box.y },
    { x: r, y: b },
    { x: box.x, y: b },
  ];
  return corners.map((c, idx) => strokeBox(c, corners[(idx + 1) % 4], margin));
}

export function measureEdgeLabel(text: string): { lines: string[]; width: number; height: number } {
  const lines = wrapTextLines(text);
  const maxWidth = Math.max(0, ...lines.map((line) => textWidth(line, 10.5)));
  return {
    lines,
    width: Math.max(20, maxWidth + 10),
    height: 12 * lines.length + 6,
  };
}

function defaultSegmentAnchor(a: Point, b: Point, w: number, h: number): Point {
  const midX = (a.x + b.x) / 2;
  const midY = (a.y + b.y) / 2;
  const horizontal = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);
  return horizontal ? { x: midX - w / 2, y: midY - h - 6 } : { x: midX + 8, y: midY - h / 2 };
}

export function computeEdgeLabelBox(
  points: readonly Point[],
  text: string,
  labelOffset?: Point,
): EdgeLabelLayout | null {
  if (!text.trim() || points.length < 2) return null;
  let bestA = points[0];
  let bestB = points[1];
  let bestLen = -1;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i];
    const b = points[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len > bestLen) {
      bestLen = len;
      bestA = a;
      bestB = b;
    }
  }
  const { lines, width, height } = measureEdgeLabel(text);
  const defaultOrigin = defaultSegmentAnchor(bestA, bestB, width, height);
  return {
    lines,
    defaultOrigin,
    box: {
      x: defaultOrigin.x + (labelOffset?.x ?? 0),
      y: defaultOrigin.y + (labelOffset?.y ?? 0),
      width,
      height,
    },
  };
}

export interface EdgeLabelPlacementOptions {
  /** Soft bounding container (e.g. enclosing composite) to keep internal edge labels inside. */
  container?: RectBox;
  /** Maximum distance from the edge anchor point to the nearest point on the label box. */
  maxDistance?: number;
}

function pointToBoxDistance(p: Point, box: RectBox): number {
  const dx = Math.max(box.x - p.x, 0, p.x - (box.x + box.width));
  const dy = Math.max(box.y - p.y, 0, p.y - (box.y + box.height));
  return Math.hypot(dx, dy);
}

export function placeEdgeLabelAvoidingObstacles(
  points: readonly Point[],
  text: string,
  obstacles: readonly RectBox[],
  clearance = 8,
  options?: EdgeLabelPlacementOptions,
): Point | undefined {
  const base = computeEdgeLabelBox(points, text);
  if (!base) return undefined;
  const container = options?.container;
  const outsideArea = (box: RectBox) =>
    container ? Math.max(0, box.width * box.height - overlapArea(box, container)) : 0;

  if (!obstacles.some((obs) => boxesOverlap(base.box, obs)) && outsideArea(base.box) <= EPSILON) {
    return undefined;
  }

  const { width: w, height: h } = base.box;
  const segments = Array.from({ length: points.length - 1 }, (_, i) => {
    const a = points[i];
    const b = points[i + 1];
    return { a, b, len: Math.abs(b.x - a.x) + Math.abs(b.y - a.y) };
  }).sort((u, v) => v.len - u.len);

  const offsets = [clearance, clearance + 10, clearance + 20, clearance + 32, clearance + 48];
  const maxDist = options?.maxDistance ?? Math.max(56, clearance + 48);

  const baseOverlap = obstacles.reduce((sum, obs) => sum + overlapArea(base.box, obs), 0);
  let bestPenalty = baseOverlap + outsideArea(base.box) * 0.25;
  let bestEdgeDist = 0;
  let bestOriginDist = 0;
  let bestOrigin: Point | undefined;

  for (const offset of offsets) {
    let zeroEdgeDist = Infinity;
    let zeroOriginDist = Infinity;
    let zeroOrigin: Point | undefined;

    for (const { a, b, len } of segments) {
      const fractions = len >= 24 ? [0.5, 0.35, 0.65] : [0.5];
      for (const frac of fractions) {
        const px = a.x + (b.x - a.x) * frac;
        const py = a.y + (b.y - a.y) * frac;
        const anchor: Point = { x: px, y: py };
        const candidates: Point[] = [
          { x: px - w / 2, y: py - h - offset },
          { x: px - w / 2, y: py + offset },
          { x: px + offset, y: py - h / 2 },
          { x: px - w - offset, y: py - h / 2 },
          { x: px - w * 0.25, y: py - h - offset },
          { x: px - w * 0.75, y: py - h - offset },
          { x: px - w * 0.25, y: py + offset },
          { x: px - w * 0.75, y: py + offset },
        ];
        if (container && container.width >= w) {
          const padX = container.width >= w + 4 ? 2 : 0;
          const clampedX = Math.max(
            container.x + padX,
            Math.min(container.x + container.width - w - padX, px - w / 2),
          );
          candidates.push(
            { x: clampedX, y: py - h - offset },
            { x: clampedX, y: py + offset },
            { x: clampedX, y: py - h / 2 },
          );
          if (container.height >= h) {
            const padY = container.height >= h + 4 ? 2 : 0;
            const minY = container.y + padY;
            const maxY = container.y + container.height - h - padY;
            const clampY = (y: number) => Math.max(minY, Math.min(maxY, y));
            candidates.push(
              { x: clampedX, y: clampY(py - h - offset) },
              { x: clampedX, y: clampY(py + offset) },
              { x: clampedX, y: clampY(py - h / 2) },
            );
            if (offset === clearance) {
              // Snap neatly above/below nearby obstacles intersecting this horizontal span inside the container.
              for (const obs of obstacles) {
                if (obs.x + obs.width <= clampedX + EPSILON || obs.x >= clampedX + w - EPSILON) continue;
                if (obs.y > py + maxDist + h || obs.y + obs.height < py - maxDist - h) continue;
                for (const gap of [2, 1]) {
                  const aboveY = obs.y - h - gap;
                  if (aboveY >= container.y - EPSILON && aboveY + h <= container.y + container.height + EPSILON) {
                    candidates.push({ x: clampedX, y: aboveY });
                  }
                  const belowY = obs.y + obs.height + gap;
                  if (belowY >= container.y - EPSILON && belowY + h <= container.y + container.height + EPSILON) {
                    candidates.push({ x: clampedX, y: belowY });
                  }
                }
              }
            }
          }
        }
        for (const origin of candidates) {
          const cand: RectBox = { x: origin.x, y: origin.y, width: w, height: h };
          const edgeDist = pointToBoxDistance(anchor, cand);
          if (edgeDist > maxDist) continue;
          let overlap = 0;
          for (const obs of obstacles) {
            overlap += overlapArea(cand, obs);
          }
          const outside = outsideArea(cand);
          const originDist = Math.hypot(origin.x - base.defaultOrigin.x, origin.y - base.defaultOrigin.y);
          if (overlap <= EPSILON && outside <= EPSILON) {
            if (
              edgeDist < zeroEdgeDist - EPSILON ||
              (Math.abs(edgeDist - zeroEdgeDist) <= EPSILON && originDist < zeroOriginDist)
            ) {
              zeroEdgeDist = edgeDist;
              zeroOriginDist = originDist;
              zeroOrigin = origin;
            }
            continue;
          }
          const penalty = overlap + outside * 0.25;
          if (
            penalty < bestPenalty - EPSILON ||
            (Math.abs(penalty - bestPenalty) <= EPSILON &&
              (edgeDist < bestEdgeDist - EPSILON ||
                (Math.abs(edgeDist - bestEdgeDist) <= EPSILON && originDist < bestOriginDist)))
          ) {
            bestPenalty = penalty;
            bestEdgeDist = edgeDist;
            bestOriginDist = originDist;
            bestOrigin = origin;
          }
        }
      }
    }

    if (zeroOrigin) {
      return {
        x: zeroOrigin.x - base.defaultOrigin.x,
        y: zeroOrigin.y - base.defaultOrigin.y,
      };
    }
  }

  if (!bestOrigin) return undefined;
  return {
    x: bestOrigin.x - base.defaultOrigin.x,
    y: bestOrigin.y - base.defaultOrigin.y,
  };
}
