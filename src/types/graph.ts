/**
 * Shared Graph, Layout, Metrics, and Serialization contracts.
 *
 * Strictly separates semantic graph structure from layout coordinates so that:
 * - UnderlyingGraph holds complete original hierarchy, coordinates, and waypoints.
 * - VisibleGraph is a pure projection derived from UnderlyingGraph + collapsed states.
 */

export interface Point {
  x: number;
  y: number;
}

export type UmlVertexKind = 'state' | 'submachine' | 'final' | 'pseudostate';

export type PseudostateKind =
  | 'initial'
  | 'choice'
  | 'junction'
  | 'fork'
  | 'join'
  | 'shallowHistory'
  | 'deepHistory'
  | 'entryPoint'
  | 'exitPoint'
  | 'terminate';

export interface StateBehaviors {
  entry?: string[];
  do?: string[];
  exit?: string[];
  defer?: string[];
  invariant?: string;
}

export interface InternalTransition {
  id: string;
  triggers?: string[];
  guard?: string;
  effect?: string;
  sourceText?: string;
  sourceInteractionId?: string;
}

export interface SubmachineReference {
  id: string;
  displayName?: string;
}

export type RegionRole = 'composite' | 'orthogonal-region';

export interface UmlDiagnostic {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  elementId?: string;
}

export interface StateNode {
  id: string;
  label?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  regionId: string | null;
  isUserCreated?: boolean;
  umlKind?: UmlVertexKind;
  pseudostateKind?: PseudostateKind;
  behaviors?: StateBehaviors;
  submachine?: SubmachineReference;
  internalTransitions?: InternalTransition[];
  anonymous?: boolean;
  /** Optional process-algebra interaction identifier (Stage 2 shared contract). */
  interaction?: string;
}

export interface TransitionEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  waypoints: Point[];
  isUserCreated?: boolean;
  triggers?: string[];
  guard?: string;
  effect?: string;
  sourceText?: string;
  sourceInteractionId?: string;
  labelOffset?: Point;
  labelPosition?: Point;
}

export type SubmachineDisplayMode = 'expanded' | 'collapsed' | 'faded' | 'hidden' | 'compact';

export interface LocalLayoutSnapshot {
  version: 1;
  /** Node positions and edge bends are relative to the containing region origin. */
  nodes: Record<string, { x: number; y: number; width: number; height: number }>;
  regions: Record<string, { x: number; y: number; width: number; height: number }>;
  transitions: Record<string, Point[]>;
}

export interface RegionNode {
  id: string;
  label?: string;
  parentId: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  collapsed: boolean;
  submachineId?: string;
  displayMode?: SubmachineDisplayMode;
  localLayout?: LocalLayoutSnapshot;
  /** Position of the circular proxy node when collapsed; defaults to region center. */
  collapsedPosition?: Point;
  /** Radius of the circular proxy node when collapsed. */
  collapsedRadius?: number;
  role?: RegionRole;
  behaviors?: StateBehaviors;
  internalTransitions?: InternalTransition[];
  anonymous?: boolean;
  separatorSegments?: [Point, Point][];
}

/** Zoom limit allows recursively compacted states to become readable. */
export const MAX_DIAGRAM_ZOOM = 4096;

export interface DiagramViewport {
  x: number;
  y: number;
  scale: number;
}

export interface DiagramViewState {
  viewport: DiagramViewport;
  hierarchyDepth: 1 | 2 | 3;
  focusedSubmachineId?: string;
  showExternalConnections: boolean;
  /** Per-view exceptions to the global hierarchy depth. */
  displayOverrides: Record<string, SubmachineDisplayMode>;
}

export interface PresentationState {
  version: 1;
  views: Record<string, DiagramViewState>;
  /** Window which exported this file; used when opening in a new browser session. */
  activeViewId?: string;
}

export interface StateMachineMeta {
  name?: string;
  savedAt?: string;
  /** Optional original process-algebra source text for future unified PA integration. */
  source?: string;
  context?: Record<string, unknown>;
}

export interface StateMachineDocument {
  schemaVersion: '1.0' | '1.1';
  /** True when coordinates are finalized/saved; Load must NEVER auto-relayout if true. */
  layoutApplied: boolean;
  nodes: StateNode[];
  edges: TransitionEdge[];
  regions: RegionNode[];
  presentation?: PresentationState;
  metadata?: Record<string, unknown>;
  meta?: StateMachineMeta;
}

/** Standard external input format (from upstream groups, before initial layout). */
export interface ExternalNodeInput
  extends Pick<
    StateNode,
    'umlKind' | 'pseudostateKind' | 'behaviors' | 'submachine' | 'internalTransitions' | 'anonymous' | 'interaction'
  > {
  id: string;
  label?: string;
  regionId?: string | null;
  width?: number;
  height?: number;
}

export interface ExternalEdgeInput extends Pick<TransitionEdge, 'triggers' | 'guard' | 'effect' | 'sourceText' | 'sourceInteractionId' | 'labelOffset' | 'labelPosition'> {
  id?: string;
  source: string;
  target: string;
  label?: string;
}

export interface ExternalRegionInput extends Pick<RegionNode, 'role' | 'behaviors' | 'internalTransitions' | 'anonymous' | 'separatorSegments' | 'displayMode' | 'submachineId'> {
  id: string;
  label?: string;
  parent?: string | null;
  parentId?: string | null;
  children?: string[];
}

export interface ExternalGraphInput {
  nodes: ExternalNodeInput[];
  edges: ExternalEdgeInput[];
  regions?: ExternalRegionInput[];
  metadata?: Record<string, unknown>;
  meta?: StateMachineMeta;
}

/** Visible projection types rendered by the Interactive Editor. */
export interface VisibleNode {
  id: string;
  label?: string;
  kind: 'state' | 'collapsed-region' | 'compact-region' | 'boundary-proxy' | 'external-placeholder';
  x: number;
  y: number;
  width: number;
  height: number;
  radius?: number;
  regionId: string | null;
  sourceRegionId?: string;
  isUserCreated?: boolean;
  umlKind?: UmlVertexKind;
  pseudostateKind?: PseudostateKind;
  behaviors?: StateBehaviors;
  submachine?: SubmachineReference;
  internalTransitions?: InternalTransition[];
  anonymous?: boolean;
  displayMode?: SubmachineDisplayMode;
  opacity?: number;
  /** Display coordinates = model coordinates × scale + (x, y). */
  coordinateTransform?: { scale: number; x: number; y: number };
  rectangularProxy?: boolean;
  contentsTransform?: VisibleNode['coordinateTransform'];
  external?: {
    originalExternalStateId: string;
    originalTransitionId: string;
    internalEndpointId: string;
    direction: 'incoming' | 'outgoing';
    containingSubmachineId: string;
  };
}

export interface VisibleEdge {
  id: string;
  /** Semantic source/target in UnderlyingGraph (never mutated by collapse). */
  originalSource: string;
  originalTarget: string;
  /** Currently rendered endpoints (redirected to collapsed region proxy if needed). */
  displaySource: string;
  displayTarget: string;
  label?: string;
  waypoints: Point[];
  isRedirected: boolean;
  isUserCreated?: boolean;
  triggers?: string[];
  guard?: string;
  effect?: string;
  sourceText?: string;
  sourceInteractionId?: string;
  labelOffset?: Point;
  labelPosition?: Point;
  opacity?: number;
  isPeripheral?: boolean;
  coordinateTransform?: { scale: number; x: number; y: number };
}

export interface VisibleRegion {
  hierarchical?: boolean;
  id: string;
  label?: string;
  parentId: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  role?: RegionRole;
  behaviors?: StateBehaviors;
  internalTransitions?: InternalTransition[];
  anonymous?: boolean;
  separatorSegments?: [Point, Point][];
  displayMode?: SubmachineDisplayMode;
  opacity?: number;
  coordinateTransform?: { scale: number; x: number; y: number };
}

export interface VisibleGraph {
  nodes: VisibleNode[];
  edges: VisibleEdge[];
  regions: VisibleRegion[];
}

export interface ProjectionOptions {
  hierarchyDepth?: 1 | 2 | 3;
  displayOverrides?: Record<string, SubmachineDisplayMode>;
  focusedSubmachineId?: string;
  showExternalConnections?: boolean;
}

/** Layout Engine options & result contracts (Member B). */
export type LayoutDirection = 'LR' | 'TB';

export interface LayoutOptions {
  direction?: LayoutDirection;
  layerSpacing?: number;
  nodeSpacing?: number;
  regionPadding?: number;
  enableCrossingReduction?: boolean;
  crossingSweepIterations?: number;
}

export interface LayoutResult {
  document: StateMachineDocument;
  stats?: {
    reversedEdgeIds: string[];
    dummyNodeCount: number;
    iterationsRun: number;
  };
}

/** Independent objective evaluation metrics (Member A). */
export interface LayoutMetrics {
  edgeCrossings: number;
  nodeOverlaps: number;
  totalEdgeLength: number;
  totalBends: number;
  boundingWidth: number;
  boundingHeight: number;
  boundingArea: number;
  aspectRatio: number;
}

export interface LayoutComparison {
  baseline: LayoutMetrics;
  optimized: LayoutMetrics;
  crossingReductionCount: number;
  crossingReductionPercent: number;
}
