/** SVG rendering of a VisibleGraph. Stateless: all behaviour comes in through `handlers`. */
import type { MouseEvent, PointerEvent, Ref } from 'react';
import type { Point, VisibleEdge, VisibleGraph, VisibleNode } from '../types/graph';
import { drawEdges, type Viewport } from './geometry';
import { ArrowMarkers, UmlDiagram } from './UmlShapes';
import type { Mode, Selection } from './useDiagramInteraction';

export interface CanvasHandlers {
  onBackgroundPointerDown(event: PointerEvent): void;
  onBackgroundContextMenu(event: MouseEvent): void;
  onRegionContextMenu(event: MouseEvent, regionId: string): void;
  /** Absent where regions are not selectable. */
  onRegionPointerDown?(event: PointerEvent, regionId: string): void;
  onNodePointerDown(event: PointerEvent, node: VisibleNode): void;
  onNodeContextMenu(event: MouseEvent, node: VisibleNode): void;
  onEdgePointerDown(event: PointerEvent, edge: VisibleEdge): void;
  onEdgeLabelPointerDown?(event: PointerEvent, edge: VisibleEdge, center: Point): void;
  onEdgeDoubleClick(event: MouseEvent, edge: VisibleEdge): void;
  onWaypointPointerDown(event: PointerEvent, edge: VisibleEdge, waypoints: Point[], index: number): void;
  onWaypointContextMenu(event: MouseEvent, edge: VisibleEdge, index: number): void;
}

export interface DiagramCanvasProps {
  graph: VisibleGraph;
  viewport: Viewport;
  selection: Selection | null;
  mode: Mode;
  pendingSource: string | null;
  handlers: CanvasHandlers;
  svgRef?: Ref<SVGSVGElement>;
}

export function DiagramCanvas({
  graph,
  viewport,
  selection,
  mode,
  pendingSource,
  handlers,
  svgRef,
}: DiagramCanvasProps) {
  const edges = drawEdges(graph);
  const selectedEdge = selection?.type === 'edge' ? edges.find((item) => item.edge.id === selection.id) : undefined;
  const showHandles = mode === 'select' && selectedEdge && !selectedEdge.edge.isRedirected;

  return (
    <svg
      ref={svgRef}
      tabIndex={0}
      aria-label="State machine canvas"
      className={`diagram-canvas mode-${mode}`}
      onPointerDown={handlers.onBackgroundPointerDown}
      onContextMenu={handlers.onBackgroundContextMenu}
    >
      <defs>
        <ArrowMarkers />
      </defs>
      <g transform={`translate(${viewport.x} ${viewport.y}) scale(${viewport.scale})`}>
        <UmlDiagram
          graph={graph}
          edges={edges}
          interaction={{
            handlers,
            selectedNodeId: selection?.type === 'node' ? selection.id : undefined,
            selectedEdgeId: selectedEdge?.edge.id,
            selectedRegionId: selection?.type === 'region' ? selection.id : undefined,
            pendingSource,
            viewportScale: viewport.scale,
          }}
        />

        {showHandles &&
          selectedEdge.waypoints.map((point, index) => (
            <circle
              key={index}
              className={
                selection?.type === 'edge' && selection.waypoint === index ? 'waypoint active' : 'waypoint'
              }
              cx={point.x}
              cy={point.y}
              r={6 / viewport.scale}
              onPointerDown={(event) =>
                handlers.onWaypointPointerDown(event, selectedEdge.edge, selectedEdge.waypoints, index)
              }
              onContextMenu={(event) => handlers.onWaypointContextMenu(event, selectedEdge.edge, index)}
            />
          ))}
      </g>
    </svg>
  );
}
