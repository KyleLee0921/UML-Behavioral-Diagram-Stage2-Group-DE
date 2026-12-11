/**
 * UML 2.5 drawing of a VisibleGraph, ported from Group N's SVG renderer
 * (yyyunx/pretty-state-machine-diagrams, src/renderer/renderer.py).
 *
 * Seven layers, bottom to top, in Group N's order: containers, regions, edges,
 * symbols, node-labels, region-labels, edge-labels.
 *
 * The base look is set with SVG presentation attributes so that an exported file
 * is complete on its own; src/index.css only adds editor states on top. Without
 * `interaction` the output is the exported picture: no handlers or hit areas.
 */
import type { VisibleEdge, VisibleGraph, VisibleNode, VisibleRegion } from '../types/graph';
import type { CanvasHandlers } from './DiagramCanvas';
import { boxCenter, contentBoxes, polylinePath, type Box, type DrawnEdge } from './geometry';
import {
  barBounds,
  computeNodeLabelBox,
  computeRegionLabelBox,
  cornerRadius,
  formatBehaviorLines,
  formatInternalTransitionLines,
  formatTransitionLabel,
  formatVertexTitle,
  resolveShapeKind,
  wrapTextLines,
} from './umlGeometry';

export const UML_THEME = {
  ink: '#20252b',
  line: '#303840',
  separator: '#68727d',
  divider: '#9aa2aa',
  surface: '#ffffff',
  /** Collapsed states, and the transitions redirected to them, keep Group M's indigo. */
  region: '#6366f1',
  regionText: '#4338ca',
  proxyFill: '#eef2ff',
  accent: '#2563eb',
  font: "Inter, 'Segoe UI', 'Noto Sans TC', sans-serif",
} as const;

export interface UmlInteraction {
  handlers: CanvasHandlers;
  selectedNodeId?: string;
  selectedEdgeId?: string;
  selectedRegionId?: string;
  pendingSource?: string | null;
  viewportScale: number;
}

export interface UmlDiagramProps {
  graph: VisibleGraph;
  /** `drawEdges(graph)`; passed in so the canvas and its handles agree. */
  edges: DrawnEdge[];
  interaction?: UmlInteraction;
}

const classes = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ');

/** Parents first, so that nested regions are painted (and right-clicked) on top. */
function outermostFirst(regions: VisibleRegion[]): VisibleRegion[] {
  const byId = new Map(regions.map((region) => [region.id, region]));
  const depth = (region: VisibleRegion) => {
    let count = 0;
    for (let id = region.parentId; id && count < regions.length; id = byId.get(id)?.parentId ?? null) count++;
    return count;
  };
  return [...regions].sort((a, b) => depth(a) - depth(b));
}

/** Open "V" arrow heads, as UML draws transitions. */
export function ArrowMarkers() {
  return (
    <>
      {[
        { id: 'arrow', color: UML_THEME.line },
        { id: 'arrow-selected', color: UML_THEME.accent },
      ].map(({ id, color }) => (
        <marker
          key={id}
          id={id}
          markerWidth="10"
          markerHeight="9"
          refX="9"
          refY="4.5"
          orient="auto"
          markerUnits="strokeWidth"
        >
          <path d="M1,1 L9,4.5 L1,8" fill="none" stroke={color} strokeLinecap="round" strokeLinejoin="round" />
        </marker>
      ))}
    </>
  );
}

function Lines({
  x,
  y,
  lines,
  size,
  lineHeight,
  anchor = 'middle',
  weight,
  color = UML_THEME.ink,
}: {
  x: number;
  /** Baseline of the first line. */
  y: number;
  lines: string[];
  size: number;
  lineHeight: number;
  anchor?: 'start' | 'middle';
  weight?: number;
  color?: string;
}) {
  return (
    <text xmlSpace="preserve" textAnchor={anchor} fontSize={size} fontWeight={weight} fill={color}>
      {lines.map((line, index) => (
        <tspan key={index} x={x} y={y + index * lineHeight}>
          {line}
        </tspan>
      ))}
    </text>
  );
}

/** A name on a white card, for labels that sit across a border or a line. */
function Plate({ box, text, size, weight }: { box: Box; text: string; size: number; weight?: number }) {
  const lines = wrapTextLines(text);
  return (
    <>
      <rect x={box.x} y={box.y} width={box.width} height={box.height} fill={UML_THEME.surface} />
      <Lines
        x={box.x + box.width / 2}
        y={box.y + (box.height - 14 * lines.length) / 2 + 11}
        lines={lines}
        size={size}
        lineHeight={14}
        weight={weight}
      />
    </>
  );
}

// --- 1. containers ----------------------------------------------------------

function Containers({ graph, interaction }: UmlDiagramProps) {
  const compactBoxes = graph.nodes.filter((node) => node.kind === 'compact-region');
  return (
    <>
      {compactBoxes.map((node) => {
        const scale = node.coordinateTransform?.scale ?? 1;
        const center = boxCenter(node);
        const label = node.label ?? node.id;
        return (
          <g
            key={`compact-${node.id}`}
            className={classes(
              'node',
              'compact-region',
              interaction?.selectedNodeId === node.id && 'selected',
            )}
            style={{ opacity: node.opacity ?? 1 }}
            data-node-id={node.id}
            data-kind="compact-region"
            onPointerDown={interaction && ((event) => interaction.handlers.onNodePointerDown(event, node))}
            onContextMenu={interaction && ((event) => interaction.handlers.onNodeContextMenu(event, node))}
          >
            {interaction && <title>{`${label} (compact)`}</title>}
            <rect
              className="shape surface submachine-proxy"
              x={node.x}
              y={node.y}
              width={node.width}
              height={node.height}
              rx={8 * scale}
              fill="#f5f3ff"
              stroke={UML_THEME.regionText}
              strokeWidth={2.5 * scale}
              strokeDasharray={`${4 * scale} ${2 * scale}`}
            />
            {label && (
              <text
                x={center.x}
                y={node.y - 6 * scale}
                textAnchor="middle"
                fontSize={12 * scale}
                fontWeight={600}
                fill={UML_THEME.regionText}
                pointerEvents="none"
              >
                {label}
              </text>
            )}
          </g>
        );
      })}
      {outermostFirst(graph.regions).map((region) => {
        const box = { x: region.x, y: region.y, width: region.width, height: region.height };
        const scale = region.coordinateTransform?.scale ?? 1;
        const isSolidMuted = region.displayMode === 'faded' || region.displayMode === 'hidden';
        return (
          <g
            key={region.id}
            className={classes(
              'region',
              region.role ?? 'composite',
              region.displayMode,
              interaction?.selectedRegionId === region.id && 'selected',
              interaction?.pendingSource === region.id && 'pending',
            )}
            data-region-id={region.id}
            data-display-mode={region.displayMode ?? 'expanded'}
            style={{ opacity: region.opacity ?? 1 }}
            onContextMenu={interaction && ((event) => interaction.handlers.onRegionContextMenu(event, region.id))}
            onPointerDown={interaction && ((event) => interaction.handlers.onRegionPointerDown?.(event, region.id))}
          >
            {region.role === 'orthogonal-region' ? (
              // Only its separators are visible; this keeps it clickable.
              interaction && <rect className="shape" {...box} fill="none" pointerEvents="all" />
            ) : (
              <rect
                className="shape surface region-boundary"
                {...box}
                rx={cornerRadius(region, true) * scale}
                fill={isSolidMuted ? 'rgba(107, 114, 128, 0.04)' : UML_THEME.surface}
                stroke={isSolidMuted ? '#6b7280' : UML_THEME.ink}
                strokeWidth={1.5 * scale}
              />
            )}
          </g>
        );
      })}
    </>
  );
}

// --- 2. region separators ---------------------------------------------------

function Separators({ graph }: UmlDiagramProps) {
  return graph.regions.flatMap((region) =>
    (region.separatorSegments ?? []).map(([a, b], index) => (
      <line
        key={`${region.id}-${index}`}
        className="separator"
        x1={a.x}
        y1={a.y}
        x2={b.x}
        y2={b.y}
        stroke={UML_THEME.separator}
        strokeWidth={1.2}
        strokeDasharray="6 5"
      />
    )),
  );
}

// --- 3. edges ---------------------------------------------------------------

/** Hover text: which states the transition joins, and the label it is drawn with. */
function edgeTitle(edge: VisibleEdge): string {
  const label = formatTransitionLabel(edge);
  return `${edge.originalSource} → ${edge.originalTarget}${label ? `：${label}` : ''}`;
}

function Edges({ edges, interaction }: UmlDiagramProps) {
  return edges.map(({ edge, points }) => {
    const selected = interaction?.selectedEdgeId === edge.id;
    const path = polylinePath(points);
    const scale = edge.coordinateTransform?.scale ?? 1;
    return (
      <g
        key={edge.id}
        className={classes(
          'edge',
          selected && 'selected',
          edge.isRedirected && 'redirected',
          edge.isPeripheral && 'peripheral',
        )}
        style={{ opacity: edge.opacity ?? 1 }}
        data-edge-id={edge.id}
        data-original-source={edge.originalSource}
        data-original-target={edge.originalTarget}
        data-display-source={edge.displaySource}
        data-display-target={edge.displayTarget}
        onPointerDown={interaction && ((event) => interaction.handlers.onEdgePointerDown(event, edge))}
        onDoubleClick={interaction && ((event) => interaction.handlers.onEdgeDoubleClick(event, edge))}
      >
        {interaction && <title>{edgeTitle(edge)}</title>}
        <path
          className="edge-line"
          d={path}
          fill="none"
          stroke={edge.isRedirected ? UML_THEME.region : UML_THEME.line}
          strokeWidth={1.55 * scale}
          strokeDasharray={edge.isPeripheral ? `${5 * scale} ${3 * scale}` : undefined}
          strokeLinecap="round"
          strokeLinejoin="round"
          markerEnd={`url(#${selected ? 'arrow-selected' : 'arrow'})`}
        />
        {/* Wide invisible stroke so thin lines are easy to hit at any zoom. */}
        {interaction && (
          <path
            className="edge-hit"
            d={path}
            fill="none"
            stroke="transparent"
            strokeWidth={14 / interaction.viewportScale}
          />
        )}
      </g>
    );
  });
}

// --- 4. symbols -------------------------------------------------------------

function cross(cx: number, cy: number, arm: number): string {
  return `M ${cx - arm} ${cy - arm} L ${cx + arm} ${cy + arm} M ${cx + arm} ${cy - arm} L ${cx - arm} ${cy + arm}`;
}

function VertexSymbol({ node, hitArea }: { node: VisibleNode; hitArea: boolean }) {
  const { x, y, width, height } = node;
  const { x: cx, y: cy } = boxCenter(node);
  const radius = Math.min(width, height) / 2;
  const outline = { stroke: UML_THEME.ink, strokeWidth: 1.5 };
  const hollow = { className: 'shape surface', fill: UML_THEME.surface, ...outline };
  const solid = { className: 'shape', fill: UML_THEME.ink, ...outline };
  // Thin or open symbols would be hard to grab without their whole box.
  const hit = hitArea && <rect x={x} y={y} width={width} height={height} fill="none" pointerEvents="all" />;
  const kind = resolveShapeKind(node);

  switch (kind) {
    case 'collapsed-region':
      return (
        <>
          <circle
            className="shape surface"
            cx={cx}
            cy={cy}
            r={node.radius ?? width / 2}
            fill={UML_THEME.proxyFill}
            stroke={UML_THEME.regionText}
            strokeWidth={1.5}
          />
          <g textAnchor="middle" pointerEvents="none">
            <text x={cx} y={cy - 7} fontSize={16} fill={UML_THEME.regionText}>
              ⊕
            </text>
            <text x={cx} y={cy + 13} fontSize={12} fill={UML_THEME.ink}>
              {node.label ?? node.id}
            </text>
          </g>
        </>
      );
    case 'choice':
      return (
        <path {...hollow} d={`M ${cx} ${y} L ${x + width} ${cy} L ${cx} ${y + height} L ${x} ${cy} Z`} />
      );
    case 'fork':
    case 'join':
      return (
        <>
          <rect {...barBounds(node)} className="shape" fill={UML_THEME.ink} />
          {hit}
        </>
      );
    case 'initial':
    case 'junction':
      return (
        <>
          <circle {...solid} cx={cx} cy={cy} r={radius} />
          {hit}
        </>
      );
    case 'final':
      return (
        <>
          <circle {...hollow} cx={cx} cy={cy} r={radius * 0.96} />
          <circle cx={cx} cy={cy} r={radius * 0.62} fill={UML_THEME.ink} />
          {hit}
        </>
      );
    case 'shallowHistory':
    case 'deepHistory':
      return (
        <>
          <circle {...hollow} cx={cx} cy={cy} r={radius} />
          <text x={cx} y={cy + 4} textAnchor="middle" fontSize={11} fontWeight={600} fill={UML_THEME.ink}>
            {kind === 'shallowHistory' ? 'H' : 'H*'}
          </text>
          {hit}
        </>
      );
    case 'entryPoint':
    case 'exitPoint':
      return (
        <>
          <circle {...hollow} cx={cx} cy={cy} r={radius} />
          {kind === 'exitPoint' && <path d={cross(cx, cy, radius * 0.56)} stroke={UML_THEME.ink} strokeWidth={1.8} />}
          {hit}
        </>
      );
    case 'terminate':
      return (
        <>
          <path className="shape" d={cross(cx, cy, radius * 0.8)} stroke={UML_THEME.ink} strokeWidth={1.8} />
          {hit}
        </>
      );
    default:
      return <rect {...hollow} x={x} y={y} width={width} height={height} rx={cornerRadius(node)} />;
  }
}

function Symbols({ graph, interaction }: UmlDiagramProps) {
  return graph.nodes
    .filter((node) => node.kind !== 'compact-region' && node.kind !== 'boundary-proxy')
    .map((node) => {
      const scale = node.coordinateTransform?.scale ?? 1;
      const center = boxCenter(node);
      if (node.kind === 'external-placeholder') {
        return (
          <g
            key={node.id}
            className="node external-placeholder"
            data-node-id={node.id}
            data-kind="external-placeholder"
            data-external-state-id={node.external?.originalExternalStateId}
            data-external-transition-id={node.external?.originalTransitionId}
            data-internal-endpoint-id={node.external?.internalEndpointId}
            data-external-direction={node.external?.direction}
            data-containing-submachine-id={node.external?.containingSubmachineId}
          >
            {interaction && (
              <title>
                {node.external
                  ? `${node.label ?? node.id} [${node.external.originalExternalStateId}] · ${node.external.direction} · ${node.external.originalTransitionId} → ${node.external.internalEndpointId}`
                  : (node.label ?? node.id)}
              </title>
            )}
            <rect
              className="shape placeholder-box"
              x={node.x}
              y={node.y}
              width={node.width}
              height={node.height}
              rx={8 * scale}
              fill="#f3f4f6"
              stroke="#9ca3af"
              strokeWidth={1.5 * scale}
              strokeDasharray="4 3"
            />
            <text
              x={center.x}
              y={center.y + 4 * scale}
              textAnchor="middle"
              fontSize={12 * scale}
              fill="#374151"
              pointerEvents="none"
            >
              {node.label ?? node.id}
            </text>
          </g>
        );
      }
      return (
        <g
          key={node.id}
          className={classes(
            'node',
            node.kind === 'state' ? 'state' : 'collapsed',
            node.isUserCreated && 'user-created',
            interaction?.selectedNodeId === node.id && 'selected',
            interaction?.pendingSource === node.id && 'pending',
          )}
          style={{ opacity: node.opacity ?? 1 }}
          data-node-id={node.id}
          data-kind={resolveShapeKind(node)}
          onPointerDown={interaction && ((event) => interaction.handlers.onNodePointerDown(event, node))}
          onContextMenu={interaction && ((event) => interaction.handlers.onNodeContextMenu(event, node))}
        >
          {interaction && <title>{`${node.label ?? node.id} (${Math.round(node.x)}, ${Math.round(node.y)})`}</title>}
          <VertexSymbol node={node} hitArea={interaction !== undefined} />
        </g>
      );
    });
}

// --- 5. node labels (including the header of composite states) --------------

function Divider({ box, y }: { box: Box; y: number }) {
  return <line x1={box.x + 1} y1={y} x2={box.x + box.width - 1} y2={y} stroke={UML_THEME.divider} strokeWidth={1} />;
}

/** Behaviors above internal transitions, each list under its own rule. */
function Compartments({ box, top, behaviors, internal }: { box: Box; top: number; behaviors: string[]; internal: string[] }) {
  if (behaviors.length + internal.length === 0) return null;
  const split = behaviors.length > 0 && internal.length > 0;
  // The second rule gets the 8px that node and header sizes reserve for it.
  const internalTop = split ? top + behaviors.length * 13 + 8 : top;
  const list = (lines: string[], y: number) => (
    <Lines x={box.x + 8} y={y + 14} lines={lines} size={9.5} lineHeight={13} anchor="start" />
  );
  return (
    <>
      <Divider box={box} y={top} />
      {behaviors.length > 0 && list(behaviors, top)}
      {split && <Divider box={box} y={internalTop} />}
      {internal.length > 0 && list(internal, internalTop)}
    </>
  );
}

/**
 * Where a composite is named: centred on its top border, or beside an entry/exit
 * point sitting there, which the name would otherwise hide.
 */
export function compositeNameBox(region: VisibleRegion, nodes: VisibleNode[]): Box | null {
  const centred = computeRegionLabelBox(region);
  if (!centred) return null;
  const level = nodes.filter(
    (node) =>
      ['entryPoint', 'exitPoint'].includes(resolveShapeKind(node)) &&
      node.y < centred.y + centred.height &&
      node.y + node.height > centred.y,
  );
  const free = (x: number) => level.every((port) => x + centred.width <= port.x || x >= port.x + port.width);
  const inside = (x: number) => x >= region.x + 8 && x + centred.width <= region.x + region.width - 8;
  const options = [centred.x, ...level.flatMap((port) => [port.x - centred.width - 4, port.x + port.width + 4])]
    .filter(free)
    .sort((a, b) => Math.abs(a - centred.x) - Math.abs(b - centred.x));
  return { ...centred, x: options.find(inside) ?? options[0] ?? centred.x };
}

/** Every box something is drawn in, including names that stick out of their shapes. */
export function drawnBoxes(graph: VisibleGraph): Box[] {
  const nodeNames = graph.nodes.map((node) => (node.kind === 'state' ? computeNodeLabelBox(node) : null));
  const regionNames = graph.regions.map((region) =>
    region.role === 'orthogonal-region' ? computeRegionLabelBox(region) : compositeNameBox(region, graph.nodes),
  );
  return [...contentBoxes(graph), ...[...nodeNames, ...regionNames].filter((box): box is Box => box !== null)];
}

function CompositeHeader({ region, nodes }: { region: VisibleRegion; nodes: VisibleNode[] }) {
  const labelBox = compositeNameBox(region, nodes);
  const top = Math.max(17, (labelBox?.height ?? 0) / 2 + 7);
  return (
    <>
      <Compartments
        box={region}
        top={region.y + top}
        behaviors={formatBehaviorLines(region.behaviors)}
        internal={formatInternalTransitionLines(region.internalTransitions)}
      />
      {labelBox && <Plate box={labelBox} text={region.label!} size={12} weight={600} />}
    </>
  );
}

function NodeText({ node }: { node: VisibleNode }) {
  if (
    node.kind === 'collapsed-region' ||
    node.kind === 'compact-region' ||
    node.kind === 'boundary-proxy' ||
    node.kind === 'external-placeholder'
  ) {
    return null;
  }
  const scale = node.coordinateTransform?.scale ?? 1;
  if (node.umlKind === 'pseudostate' || node.umlKind === 'final') {
    const box = computeNodeLabelBox(node);
    return box ? <Plate box={box} text={node.label!} size={11 * scale} /> : null;
  }
  const title = formatVertexTitle(node);
  const titleLines = title ? wrapTextLines(title) : [];
  const behaviors = scale < 0.7 ? [] : formatBehaviorLines(node.behaviors);
  const internal = scale < 0.7 ? [] : formatInternalTransitionLines(node.internalTransitions);
  const bare = behaviors.length === 0 && internal.length === 0;
  const { x: cx, y: cy } = boxCenter(node);
  return (
    <>
      {title && (
        <Lines
          x={cx}
          y={bare ? cy - ((titleLines.length - 1) * 14 * scale) / 2 + 4 * scale : node.y + 17 * scale}
          lines={titleLines}
          size={12 * scale}
          lineHeight={14 * scale}
        />
      )}
      <Compartments
        box={node}
        top={node.y + (title ? 28 + (titleLines.length - 1) * 14 : 8)}
        behaviors={behaviors}
        internal={internal}
      />
    </>
  );
}

function NodeLabels({ graph }: UmlDiagramProps) {
  return (
    <>
      {graph.regions
        .filter((region) => region.role !== 'orthogonal-region')
        .map((region) => (
          <g key={region.id} data-node-label-id={region.id} style={{ opacity: region.opacity ?? 1 }}>
            <CompositeHeader region={region} nodes={graph.nodes} />
          </g>
        ))}
      {graph.nodes.map((node) => (
        <g key={node.id} data-node-label-id={node.id} style={{ opacity: node.opacity ?? 1 }}>
          <NodeText node={node} />
        </g>
      ))}
    </>
  );
}

// --- 6. region names --------------------------------------------------------

/** Parallel regions are named in the gap of their separator; composites are named above. */
function RegionNames({ graph }: UmlDiagramProps) {
  return graph.regions.map((region) => {
    const box = region.role === 'orthogonal-region' ? computeRegionLabelBox(region) : null;
    return box ? (
      <g key={region.id} data-region-label-id={region.id}>
        <Plate box={box} text={region.label!} size={11} weight={600} />
      </g>
    ) : null;
  });
}

// --- 7. transition labels ---------------------------------------------------

function EdgeLabels({ edges, interaction }: UmlDiagramProps) {
  return edges.map(({ edge, labelLines, labelBox }) =>
    labelLines && labelBox ? (
      <g
        key={edge.id}
        className={classes('edge-label', interaction?.selectedEdgeId === edge.id && 'selected')}
        data-edge-label-id={edge.id}
        onPointerDown={interaction && ((event) => interaction.handlers.onEdgePointerDown(event, edge))}
      >
        <rect {...labelBox} rx={3} fill={UML_THEME.surface} />
        <Lines
          x={labelBox.x + labelBox.width / 2}
          y={labelBox.y + 12}
          lines={labelLines}
          size={10.5}
          lineHeight={12}
          color={UML_THEME.line}
        />
      </g>
    ) : null,
  );
}

const LAYERS = [
  { name: 'containers', Layer: Containers, passive: false },
  { name: 'regions', Layer: Separators, passive: true },
  { name: 'edges', Layer: Edges, passive: false },
  { name: 'symbols', Layer: Symbols, passive: false },
  { name: 'node-labels', Layer: NodeLabels, passive: true },
  { name: 'region-labels', Layer: RegionNames, passive: true },
  { name: 'edge-labels', Layer: EdgeLabels, passive: false },
];

export function UmlDiagram(props: UmlDiagramProps) {
  return (
    <g fontFamily={UML_THEME.font}>
      {LAYERS.map(({ name, Layer, passive }) => (
        // Passive layers let clicks through to the shape underneath.
        <g key={name} data-layer={name} pointerEvents={passive ? 'none' : undefined}>
          <Layer {...props} />
        </g>
      ))}
    </g>
  );
}
