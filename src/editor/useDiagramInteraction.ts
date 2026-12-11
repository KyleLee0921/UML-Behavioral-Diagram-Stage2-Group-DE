/**
 * Pointer, keyboard and menu behaviour of the canvas. All document changes go
 * through `backend` or ./editorActions; nothing here ever runs a layout.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { displayMode, unprojectPoint } from '../model/visibleProjection';
import { defaultView } from './windowSession';
import { MAX_DIAGRAM_ZOOM } from '../types/graph';
import type { DiagramViewState, LayoutDirection, Point, StateMachineDocument, SubmachineDisplayMode, VisibleGraph } from '../types/graph';
import { backend } from './backend';
import type { CanvasHandlers } from './DiagramCanvas';
import {
  countContents,
  createComposite,
  createTransition,
  createVertex,
  deleteElement,
  dragNode,
  insertAt,
  removeAt,
  replaceAt,
  type ElementChoice,
  type ElementKind,
} from './editorActions';
import { drawEdges, fitViewport, nearestSegmentIndex, screenToWorld, zoomAt, type Box, type Viewport } from './geometry';
import { drawnBoxes } from './UmlShapes';

export type Mode = 'select' | 'add-state' | 'add-transition';

export type Selection =
  | { type: 'node'; id: string }
  | { type: 'edge'; id: string; waypoint: number | null }
  | { type: 'region'; id: string };

export type ContextAction = 'collapse' | 'fade' | 'hide' | 'restore' | 'expand' | 'expand-full' | 'compact' | 'open-window';

const menuModes: Record<Exclude<ContextAction, 'open-window'>, SubmachineDisplayMode> = {
  collapse: 'collapsed', fade: 'faded', hide: 'hidden', restore: 'expanded',
  expand: 'expanded', 'expand-full': 'expanded', compact: 'compact',
};

export interface ContextMenu {
  /** Canvas-relative screen position. */
  x: number;
  y: number;
  regionId: string;
  displayMode: SubmachineDisplayMode;
}

// `start` is in client coordinates. Edits are applied to the document captured
// when the drag began, so intermediate positions leave no trace.
type Drag = { start: Point; view: Viewport; moved: boolean; localScale?: number } & (
  /** A pan that never moves was a click, which selects `clickedRegion`. */
  | { kind: 'pan'; clickedRegion?: string }
  | { kind: 'node'; id: string; origin: Point; doc: StateMachineDocument }
  | { kind: 'region-proxy'; id: string; origin: Point; doc: StateMachineDocument }
  | { kind: 'label'; id: string; origin: Point; doc: StateMachineDocument }
  | { kind: 'waypoint'; edgeId: string; index: number; waypoints: Point[]; doc: StateMachineDocument }
);

const DRAG_THRESHOLD = 3;
const EMPTY_GRAPH: VisibleGraph = { nodes: [], edges: [], regions: [] };
const SHOW_MARGIN = 24;

/** Pan, without zooming, so that the middle of `box` is on a canvas of this size. */
export function showBox(view: Viewport, box: Box, width: number, height: number): Viewport {
  const x = (box.x + box.width / 2) * view.scale + view.x;
  const y = (box.y + box.height / 2) * view.scale + view.y;
  const onCanvas = x > SHOW_MARGIN && x < width - SHOW_MARGIN && y > SHOW_MARGIN && y < height - SHOW_MARGIN;
  return onCanvas ? view : { ...view, x: view.x + width / 2 - x, y: view.y + height / 2 - y };
}

/** Where on the diagram a selection is drawn. */
function selectionBox(graph: VisibleGraph, selection: Selection): Box | undefined {
  if (selection.type !== 'edge') {
    return [...graph.nodes, ...graph.regions].find((item) => item.id === selection.id);
  }
  const points = drawEdges(graph).find((item) => item.edge.id === selection.id)?.points;
  if (!points) return undefined;
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

export function useDiagramInteraction(
  doc: StateMachineDocument | null,
  setDoc: (doc: StateMachineDocument) => void,
  notify: (message: string) => void,
  direction: LayoutDirection = 'LR',
  isActive = true,
  initialView: DiagramViewState = defaultView(),
) {
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag | null>(null);
  const draggingDocRef = useRef(false);
  const [isDragging, setIsDragging] = useState(false);
  const [viewport, setViewport] = useState<Viewport>(initialView.viewport);
  const [mode, setModeState] = useState<Mode>('select');
  const [pendingSource, setPendingSource] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [menu, setMenu] = useState<ContextMenu | null>(null);
  const [element, setElement] = useState<ElementChoice>('state');
  const [settings, setSettings] = useState<Omit<DiagramViewState, 'viewport'>>(() => ({
    hierarchyDepth: initialView.hierarchyDepth,
    displayOverrides: initialView.displayOverrides,
    focusedSubmachineId: initialView.focusedSubmachineId,
    showExternalConnections: initialView.showExternalConnections,
  }));
  const projection = useMemo(() => doc && settings.focusedSubmachineId &&
    !doc.regions.some(region => region.id === settings.focusedSubmachineId)
    ? { ...settings, focusedSubmachineId: undefined } : settings, [doc, settings]);
  const viewState = useMemo(() => ({ ...projection, viewport }), [projection, viewport]);
  const graph = useMemo(() => doc ? backend.projectVisibleGraph(doc, projection) : EMPTY_GRAPH, [doc, projection]);

  const setViewState = useCallback(({ viewport: nextViewport, ...next }: DiagramViewState) => {
    setSettings(next);
    setViewport(nextViewport);
  }, []);
  const setHierarchyDepth = useCallback((hierarchyDepth: DiagramViewState['hierarchyDepth']) => {
    setSettings(current => ({ ...current, hierarchyDepth, displayOverrides: {} }));
    setMenu(null);
    setSelection(null);
    setPendingSource(null);
  }, []);
  const toggleExternalConnections = () => {
    setSettings(current => ({ ...current, showExternalConnections: !current.showExternalConnections }));
  };

  const setMode = useCallback((next: Mode) => {
    setModeState(next);
    setPendingSource(null);
    setMenu(null);
  }, []);

  const reset = useCallback(() => {
    drag.current = null;
    draggingDocRef.current = false;
    setIsDragging(false);
    setMode('select');
    setSelection(null);
  }, [setMode]);

  const fitToView = useCallback((target: StateMachineDocument, options = projection) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;
    setViewport(fitViewport(drawnBoxes(backend.projectVisibleGraph(target, options)), rect.width, rect.height));
  }, [projection]);

  const zoomBy = useCallback((factor: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    const anchor = rect ? { x: rect.width / 2, y: rect.height / 2 } : { x: 400, y: 300 };
    setMenu(null);
    setViewport((view) => zoomAt(view, anchor, factor, MAX_DIAGRAM_ZOOM));
  }, []);

  const deleteWaypoint = useCallback(
    (edgeId: string, index: number) => {
      const drawn = drawEdges(graph).find((item) => item.edge.id === edgeId);
      if (!doc || !drawn || drawn.edge.isRedirected) return;
      setDoc(backend.updateEdgeWaypoints(doc, edgeId, removeAt(drawn.waypoints, index).map(point => unprojectPoint(point, drawn.edge.coordinateTransform))));
      setSelection({ type: 'edge', id: edgeId, waypoint: null });
    },
    [doc, graph, setDoc],
  );

  /** Delete an element. A region that still holds something is confirmed first: there is no undo. */
  const remove = useCallback(
    (kind: ElementKind, id: string) => {
      // A drag in progress would put the element back on the next pointer move.
      if (!doc || drag.current) return;
      const region = kind === 'region' ? doc.regions.find((item) => item.id === id) : undefined;
      const inside = region ? countContents(doc, id) : 0;
      const question = `Delete "${region?.label || id}", its ${inside} elements, and their transitions?`;
      if (inside > 0 && !window.confirm(question)) return;
      setDoc(deleteElement(doc, kind, id));
      setSelection(null);
      // A transition being drawn may have started at what is now gone.
      setMode('select');
      notify('Deleted.');
    },
    [doc, setDoc, notify, setMode],
  );

  /** Select an element and make sure it can be seen: expand what hides it, pan to it. */
  const reveal = useCallback(
    (target: Selection) => {
      if (!doc) return;
      const edge = target.type === 'edge' ? doc.edges.find((item) => item.id === target.id) : undefined;
      const regions = new Map(doc.regions.map(region => [region.id, region]));
      const overrides = { ...projection.displayOverrides };
      for (const id of edge ? [edge.source, edge.target] : [target.id]) {
        let parent = regions.has(id) ? id : doc.nodes.find(node => node.id === id)?.regionId;
        while (parent) {
          overrides[parent] = 'expanded';
          parent = regions.get(parent)?.parentId;
        }
      }
      const options = { ...projection, focusedSubmachineId: undefined, displayOverrides: overrides };
      setSettings(options);
      setMode('select');
      setSelection(target);
      const rect = svgRef.current?.getBoundingClientRect();
      const box = selectionBox(backend.projectVisibleGraph(doc, options), target);
      if (rect && box) setViewport(view => showBox(view, box, rect.width, rect.height));
    },
    [doc, projection, setMode],
  );

  // Drags are tracked on window so they continue outside the canvas. (Pointer
  // capture would retarget the click/dblclick events that edges rely on.)
  useEffect(() => {
    const apply = (event: PointerEvent) => {
      const current = drag.current;
      if (!current) return;
      const dx = event.clientX - current.start.x;
      const dy = event.clientY - current.start.y;
      if (!current.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      current.moved = true;
      if (current.kind === 'pan') {
        setViewport({ ...current.view, x: current.view.x + dx, y: current.view.y + dy });
        return;
      }
      if (!draggingDocRef.current) {
        draggingDocRef.current = true;
        setIsDragging(true);
      }
      const moved = (point: Point) => ({
        x: point.x + dx / (current.view.scale * (current.localScale ?? 1)),
        y: point.y + dy / (current.view.scale * (current.localScale ?? 1)),
      });
      if (current.kind === 'node') {
        const to = moved(current.origin);
        setDoc(dragNode(current.doc, current.id, to.x, to.y));
      } else if (current.kind === 'region-proxy') {
        setDoc({ ...current.doc, regions: current.doc.regions.map(region => region.id === current.id
          ? { ...region, collapsedPosition: moved(current.origin) } : region) });
      } else if (current.kind === 'label') {
        setDoc({ ...current.doc, edges: current.doc.edges.map(edge => edge.id === current.id
          ? { ...edge, labelPosition: moved(current.origin) } : edge) });
      } else {
        const waypoints = replaceAt(current.waypoints, current.index, moved(current.waypoints[current.index]));
        setDoc(backend.updateEdgeWaypoints(current.doc, current.edgeId, waypoints));
      }
    };
    const finish = (event: PointerEvent) => {
      apply(event);
      const done = drag.current;
      if (done?.kind === 'pan' && !done.moved && done.clickedRegion) {
        setSelection({ type: 'region', id: done.clickedRegion });
      }
      drag.current = null;
      if (draggingDocRef.current) {
        draggingDocRef.current = false;
        setIsDragging(false);
      }
    };
    const abort = () => {
      drag.current = null;
      if (draggingDocRef.current) {
        draggingDocRef.current = false;
        setIsDragging(false);
      }
    };
    window.addEventListener('pointermove', apply);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', abort);
    return () => {
      window.removeEventListener('pointermove', apply);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', abort);
    };
  }, [setDoc]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isActive) return;
      // Keys typed into a form belong to the form.
      const target = event.target;
      if (
        target instanceof HTMLSelectElement ||
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (target === svgRef.current && !event.altKey && !event.metaKey) {
        if (!event.ctrlKey && ['1', '2', '3'].includes(event.key)) {
          event.preventDefault();
          setHierarchyDepth(Number(event.key) as DiagramViewState['hierarchyDepth']);
          return;
        }
        if (event.ctrlKey && ['+', '=', '-'].includes(event.key)) {
          event.preventDefault();
          zoomBy(event.key === '-' ? 1 / 1.2 : 1.2);
          return;
        }
      }
      if (event.key === 'Escape') {
        reset();
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && mode === 'select' && selection) {
        event.preventDefault();
        if (selection.type === 'edge' && selection.waypoint !== null) {
          deleteWaypoint(selection.id, selection.waypoint);
        } else {
          remove(selection.type, selection.id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [doc, mode, selection, deleteWaypoint, remove, reset, isActive, setHierarchyDepth, zoomBy]);

  // React registers wheel listeners as passive, which cannot stop page scroll/zoom.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      setMenu(null);
      setViewport((view) => zoomAt(view, anchor, Math.exp(-event.deltaY * 0.0015), MAX_DIAGRAM_ZOOM));
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, []);

  const canvasPoint = (event: { clientX: number; clientY: number }): Point => {
    const rect = svgRef.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const nearestBoundary = (screen: Point) => {
    const point = screenToWorld(viewport, screen);
    const tolerance = 6 / viewport.scale;
    let closest = tolerance;
    let match: (typeof graph.regions)[number] | undefined;
    for (const region of graph.regions) {
      if (!region.hierarchical || region.role === 'orthogonal-region') continue;
      const right = region.x + region.width;
      const bottom = region.y + region.height;
      if (point.x < region.x - tolerance || point.x > right + tolerance ||
        point.y < region.y - tolerance || point.y > bottom + tolerance) continue;
      const distance = Math.min(Math.abs(point.x - region.x), Math.abs(point.x - right),
        Math.abs(point.y - region.y), Math.abs(point.y - bottom));
      if (distance <= closest) {
        match = region;
        closest = distance;
      }
    }
    return match;
  };

  const showBoundaryMenu = (event: { clientX: number; clientY: number }, regionId?: string) => {
    const point = canvasPoint(event);
    const direct = graph.regions.find(region => region.id === regionId);
    const target = nearestBoundary(point) ?? (direct?.hierarchical ? undefined : direct);
    setMenu(target?.displayMode ? { ...point, regionId: target.id, displayMode: target.displayMode } : null);
  };

  const dragStart = (event: { clientX: number; clientY: number }) => ({
    start: { x: event.clientX, y: event.clientY },
    view: viewport,
    moved: false,
  });

  /** First call picks the source of a new transition, the second the target. */
  const pickEndpoint = (id: string) => {
    if (!doc) return;
    if (!pendingSource) {
      setPendingSource(id);
      return;
    }
    const created = createTransition(doc, pendingSource, id);
    setDoc(created.doc);
    setSelection({ type: 'edge', id: created.id, waypoint: null });
    setMode('select');
  };

  const handlers: CanvasHandlers = {
    onBackgroundPointerDown(event) {
      if (event.button !== 0) return;
      svgRef.current?.focus({ preventScroll: true });
      setMenu(null);
      if (mode === 'add-state' && doc) {
        const at = screenToWorld(viewport, canvasPoint(event));
        try {
          const hits = [...graph.regions, ...graph.nodes.filter(node => node.kind === 'compact-region')]
            .filter(item => at.x >= item.x && at.x <= item.x + item.width &&
              at.y >= item.y && at.y <= item.y + item.height);
          const placement = hits.find(item => !hits.some(other =>
            ('kind' in other ? other.regionId : other.parentId) === item.id));
          if (placement?.displayMode === 'hidden') {
            notify('Show the region contents before adding elements.');
            return;
          }
          const regionId = placement?.id ?? projection.focusedSubmachineId ?? null;
          const transform = placement && 'kind' in placement ? placement.contentsTransform : placement?.coordinateTransform;
          const modelPoint = unprojectPoint(at, transform);
          const created = element === 'composite' ? createComposite(doc, modelPoint, regionId)
            : createVertex(doc, modelPoint, element, direction, regionId);
          setDoc(created.doc);
          setSelection({ type: element === 'composite' ? 'region' : 'node', id: created.id });
          setMode('select');
        } catch (error) {
          // Stay in "add" mode, so that another place can be clicked.
          notify(error instanceof Error ? error.message : String(error));
        }
        return;
      }
      setSelection(null);
      drag.current = { kind: 'pan', ...dragStart(event) };
    },

    onBackgroundContextMenu(event) {
      event.preventDefault();
      showBoundaryMenu(event);
    },

    onRegionContextMenu(event, regionId) {
      event.preventDefault();
      event.stopPropagation();
      // A parallel region is not collapsed on its own: its composite state is.
      const region = doc?.regions.find((item) => item.id === regionId);
      const target = region?.role === 'orthogonal-region' ? (region.parentId ?? regionId) : regionId;
      showBoundaryMenu(event, target);
    },

    onRegionPointerDown(event, regionId) {
      if (event.button !== 0) return;
      // When placing an element the click falls through to the canvas.
      if (mode === 'add-state') return;
      event.stopPropagation();
      svgRef.current?.focus({ preventScroll: true });
      setMenu(null);
      if (mode === 'add-transition') {
        // Transitions join states: a click in a parallel region means its composite state.
        const region = doc?.regions.find((item) => item.id === regionId);
        pickEndpoint(region?.role === 'orthogonal-region' ? (region.parentId ?? regionId) : regionId);
        return;
      }
      setSelection(null);
      drag.current = { kind: 'pan', clickedRegion: regionId, ...dragStart(event) };
    },

    onNodePointerDown(event, node) {
      if (event.button !== 0 || !doc) return;
      if (mode === 'add-state' && node.kind === 'compact-region') return;
      event.stopPropagation();
      svgRef.current?.focus({ preventScroll: true });
      setMenu(null);
      if (mode === 'add-state' || node.kind === 'external-placeholder') return;
      if (mode === 'add-transition') {
        if (node.kind !== 'state') notify('Expand the composite state before creating a transition.');
        else pickEndpoint(node.id);
        return;
      }
      const origin = unprojectPoint(node.kind === 'state' ? node :
        { x: node.x + node.width / 2, y: node.y + node.height / 2 }, node.coordinateTransform);
      setSelection({ type: node.kind === 'state' ? 'node' : 'region', id: node.id });
      drag.current = {
        kind: node.kind === 'state' ? 'node' : 'region-proxy',
        id: node.id, origin, doc, localScale: node.coordinateTransform?.scale, ...dragStart(event),
      };
    },

    onNodeContextMenu(event, node) {
      event.preventDefault();
      event.stopPropagation();
      if (node.sourceRegionId && node.displayMode) {
        setMenu({ ...canvasPoint(event), regionId: node.sourceRegionId, displayMode: node.displayMode });
      } else {
        showBoundaryMenu(event);
      }
    },

    onEdgePointerDown(event, edge) {
      // In the "add" modes the click falls through to the canvas.
      if (event.button !== 0 || mode !== 'select') return;
      event.stopPropagation();
      setMenu(null);
      svgRef.current?.focus({ preventScroll: true });
      if (edge.isPeripheral) return;
      setSelection({ type: 'edge', id: edge.id, waypoint: null });
      if (edge.isRedirected) notify('Expand the region to edit the route of this redirected transition.');
    },

    onEdgeLabelPointerDown(event, edge, center) {
      handlers.onEdgePointerDown(event, edge);
      if (event.button !== 0 || !doc || mode !== 'select' || edge.isRedirected) return;
      drag.current = { kind: 'label', id: edge.id, origin: unprojectPoint(center, edge.coordinateTransform),
        localScale: edge.coordinateTransform?.scale, doc, ...dragStart(event) };
    },

    onEdgeDoubleClick(event, edge) {
      event.stopPropagation();
      const drawn = drawEdges(graph).find((item) => item.edge.id === edge.id);
      // Editing a redirected edge would overwrite the path Expand has to restore.
      if (!doc || !drawn || mode !== 'select' || edge.isRedirected) return;
      const point = screenToWorld(viewport, canvasPoint(event));
      const index = nearestSegmentIndex(drawn.points, point);
      setDoc(backend.updateEdgeWaypoints(doc, edge.id, insertAt(drawn.waypoints, index, point).map(p => unprojectPoint(p, edge.coordinateTransform))));
      setSelection({ type: 'edge', id: edge.id, waypoint: index });
    },

    onWaypointPointerDown(event, edge, waypoints, index) {
      if (event.button !== 0 || !doc) return;
      event.stopPropagation();
      setMenu(null);
      setSelection({ type: 'edge', id: edge.id, waypoint: index });
      drag.current = { kind: 'waypoint', edgeId: edge.id, index,
        waypoints: waypoints.map(point => unprojectPoint(point, edge.coordinateTransform)),
        localScale: edge.coordinateTransform?.scale, doc, ...dragStart(event) };
    },

    onWaypointContextMenu(event, edge, index) {
      event.preventDefault();
      event.stopPropagation();
      deleteWaypoint(edge.id, index);
    },
  };

  const setDisplayMode = (regionId: string, next: SubmachineDisplayMode) => {
    setSettings(current => ({ ...current, displayOverrides: { ...current.displayOverrides, [regionId]: next } }));
    setSelection(null);
    setMode('select');
    svgRef.current?.focus({ preventScroll: true });
  };
  const toggleCollapse = (regionId: string, collapsed: boolean) =>
    setDisplayMode(regionId, collapsed ? 'collapsed' : 'expanded');

  const closeMenu = useCallback(() => setMenu(null), []);

  const runMenuAction = (action: ContextAction, openWindow: (id: string) => void) => {
    if (!menu) return;
    if (action === 'open-window') {
      closeMenu();
      openWindow(menu.regionId);
    } else {
      setDisplayMode(menu.regionId, menuModes[action]);
    }
  };

  const regionMode = (id: string) => {
    const item = [...graph.regions, ...graph.nodes].find(item => item.id === id);
    const region = doc?.regions.find(region => region.id === id);
    return item?.displayMode ?? (region && displayMode(region, 0, projection));
  };

  return {
    svgRef,
    graph,
    viewport,
    viewState,
    setViewState,
    setHierarchyDepth,
    toggleExternalConnections,
    closeMenu,
    regionMode,
    isDragging,
    mode,
    setMode,
    element,
    setElement,
    pendingSource,
    selection,
    setSelection,
    menu,
    toggleCollapse,
    runMenuAction,
    remove,
    reveal,
    handlers,
    fitToView,
    zoomBy,
    reset,
  };
}
