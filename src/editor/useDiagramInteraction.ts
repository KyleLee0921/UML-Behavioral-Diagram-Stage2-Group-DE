/**
 * Pointer, keyboard, viewport, hierarchy-depth, and menu behaviour of the SMD canvas.
 * Integrates Groups D&E hierarchical navigation with Stage 2 UML editing controls.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DiagramViewState,
  LayoutDirection,
  Point,
  StateMachineDocument,
  SubmachineDisplayMode,
  VisibleGraph,
} from '../types/graph';
import { backend } from './backend';
import type { CanvasHandlers } from './DiagramCanvas';
import {
  countContents,
  createComposite,
  createTransition,
  createVertex,
  deleteElement,
  dragNode,
  expandTo,
  insertAt,
  removeAt,
  replaceAt,
  type ElementChoice,
  type ElementKind,
} from './editorActions';
import {
  distanceToBoxBoundary,
  drawEdges,
  fitViewport,
  nearestRegionBoundary,
  nearestSegmentIndex,
  screenToWorld,
  zoomAt,
  type Box,
  type Viewport,
} from './geometry';
import { drawnBoxes } from './UmlShapes';

export type Mode = 'select' | 'add-state' | 'add-transition';

export type Selection =
  | { type: 'node'; id: string }
  | { type: 'edge'; id: string; waypoint: number | null }
  | { type: 'region'; id: string };

export interface ContextMenu {
  /** Canvas-relative screen position. */
  x: number;
  y: number;
  regionId: string;
  displayMode: SubmachineDisplayMode;
}

export type ContextAction =
  | 'collapse'
  | 'expand'
  | 'fade'
  | 'hide'
  | 'restore'
  | 'compact'
  | 'expand-full'
  | 'open-window';

export interface DiagramNavigationOptions {
  initialView?: DiagramViewState;
  focusedSubmachineId?: string;
  persistView?: (view: DiagramViewState) => void;
  onOpenSubmachine?: (regionId: string) => void;
}

type Drag = { start: Point; view: Viewport; moved: boolean } & (
  | { kind: 'pan'; clickedRegion?: string }
  | { kind: 'node'; id: string; origin: Point; transformScale: number; doc: StateMachineDocument }
  | { kind: 'region-circle'; id: string; origin: Point; transformScale: number; doc: StateMachineDocument }
  | { kind: 'waypoint'; edgeId: string; index: number; waypoints: Point[]; transformScale: number; doc: StateMachineDocument }
);

const DRAG_THRESHOLD = 3;
const BOUNDARY_TOLERANCE_PX = 6;
const EMPTY_GRAPH: VisibleGraph = { nodes: [], edges: [], regions: [] };
const SHOW_MARGIN = 24;

/** Pan, without zooming, so that the middle of `box` is on a canvas of this size. */
export function showBox(view: Viewport, box: Box, width: number, height: number): Viewport {
  const x = (box.x + box.width / 2) * view.scale + view.x;
  const y = (box.y + box.height / 2) * view.scale + view.y;
  const onCanvas = x > SHOW_MARGIN && x < width - SHOW_MARGIN && y > SHOW_MARGIN && y < height - SHOW_MARGIN;
  return onCanvas ? view : { ...view, x: view.x + width / 2 - x, y: view.y + height / 2 - y };
}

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
  navOptions: DiagramNavigationOptions = {},
) {
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag | null>(null);
  const draggingDocRef = useRef(false);
  const [isDragging, setIsDragging] = useState(false);
  const [viewport, setViewport] = useState<Viewport>(
    navOptions.initialView?.viewport ?? { x: 0, y: 0, scale: 1 },
  );
  const [mode, setModeState] = useState<Mode>('select');
  const [pendingSource, setPendingSource] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [menu, setMenu] = useState<ContextMenu | null>(null);
  const [element, setElement] = useState<ElementChoice>('state');

  const [hierarchyDepth, setHierarchyDepthState] = useState<1 | 2 | 3>(
    navOptions.initialView?.hierarchyDepth ?? 3,
  );
  const [displayOverrides, setDisplayOverrides] = useState<Record<string, SubmachineDisplayMode>>(
    navOptions.initialView?.displayOverrides ?? {},
  );
  const [focusedSubmachineId, setFocusedSubmachineId] = useState<string | undefined>(
    navOptions.initialView?.focusedSubmachineId ?? navOptions.focusedSubmachineId,
  );
  const [showExternalConnections, setShowExternalConnections] = useState<boolean>(
    navOptions.initialView?.showExternalConnections ?? true,
  );

  const viewState: DiagramViewState = useMemo(
    () => ({
      viewport,
      hierarchyDepth,
      focusedSubmachineId,
      showExternalConnections,
      displayOverrides,
    }),
    [viewport, hierarchyDepth, focusedSubmachineId, showExternalConnections, displayOverrides],
  );

  const graph = useMemo(
    () =>
      doc
        ? backend.projectVisibleGraph(doc, {
            hierarchyDepth,
            displayOverrides,
            focusedSubmachineId,
            showExternalConnections,
          })
        : EMPTY_GRAPH,
    [doc, hierarchyDepth, displayOverrides, focusedSubmachineId, showExternalConnections],
  );

  useEffect(() => {
    navOptions.persistView?.(viewState);
  }, [navOptions.persistView, viewState]);

  const focusCanvas = () => svgRef.current?.focus();

  const setHierarchyDepth = useCallback(
    (depth: 1 | 2 | 3) => {
      setHierarchyDepthState(depth);
      const byId = new Map(doc?.regions.map((r) => [r.id, r]) ?? []);
      const overrides: Record<string, SubmachineDisplayMode> = {};
      for (const region of byId.values()) {
        if (region.role === 'orthogonal-region' || region.id === focusedSubmachineId) continue;
        let level = 1;
        let parent = region.parentId;
        const seen = new Set<string>();
        while (parent && parent !== focusedSubmachineId && !seen.has(parent)) {
          seen.add(parent);
          const p = byId.get(parent);
          if (p && p.role !== 'orthogonal-region') level++;
          parent = p?.parentId ?? null;
        }
        overrides[region.id] = level >= depth ? 'collapsed' : 'expanded';
      }
      setDisplayOverrides(overrides);
      setMenu(null);
    },
    [doc, focusedSubmachineId],
  );

  const setViewState = useCallback((view: DiagramViewState) => {
    setViewport(view.viewport);
    setHierarchyDepthState(view.hierarchyDepth);
    setDisplayOverrides(view.displayOverrides ?? {});
    setShowExternalConnections(view.showExternalConnections ?? true);
    setFocusedSubmachineId(view.focusedSubmachineId);
  }, []);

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

  const fitToView = useCallback(
    (target: StateMachineDocument, view?: DiagramViewState) => {
      const rect = svgRef.current?.getBoundingClientRect();
      if (!rect || rect.width === 0 || rect.height === 0) return;
      const opts = view ?? viewState;
      const projected = backend.projectVisibleGraph(target, {
        hierarchyDepth: opts.hierarchyDepth,
        displayOverrides: opts.displayOverrides,
        focusedSubmachineId: opts.focusedSubmachineId,
        showExternalConnections: opts.showExternalConnections,
      });
      setViewport(fitViewport(drawnBoxes(projected), rect.width, rect.height));
    },
    [viewState],
  );

  const zoomBy = useCallback((factor: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    const anchor = rect ? { x: rect.width / 2, y: rect.height / 2 } : { x: 400, y: 300 };
    setMenu(null);
    setViewport((view) => zoomAt(view, anchor, factor));
  }, []);

  const deleteWaypoint = useCallback(
    (edgeId: string, index: number) => {
      const drawn = drawEdges(graph).find((item) => item.edge.id === edgeId);
      if (!doc || !drawn || drawn.edge.isRedirected) return;
      const tf = drawn.edge.coordinateTransform ?? { scale: 1, x: 0, y: 0 };
      const modelWaypoints = drawn.waypoints.map((wp) => ({
        x: (wp.x - tf.x) / tf.scale,
        y: (wp.y - tf.y) / tf.scale,
      }));
      setDoc(backend.updateEdgeWaypoints(doc, edgeId, removeAt(modelWaypoints, index)));
      setSelection({ type: 'edge', id: edgeId, waypoint: null });
    },
    [doc, graph, setDoc],
  );

  const remove = useCallback(
    (kind: ElementKind, id: string) => {
      if (!doc || drag.current) return;
      const region = kind === 'region' ? doc.regions.find((item) => item.id === id) : undefined;
      const inside = region ? countContents(doc, id) : 0;
      const question = `刪除「${region?.label || id}」會一併移除裡面的 ${inside} 個元件和相關連線，確定嗎？`;
      if (inside > 0 && !window.confirm(question)) return;
      setDoc(deleteElement(doc, kind, id));
      setSelection(null);
      setMode('select');
      notify('已刪除。');
    },
    [doc, setDoc, notify, setMode],
  );

  const reveal = useCallback(
    (target: Selection) => {
      if (!doc) return;
      const edge = target.type === 'edge' ? doc.edges.find((item) => item.id === target.id) : undefined;
      const { doc: opened, expanded } = expandTo(doc, edge ? [edge.source, edge.target] : [target.id]);
      if (expanded.length > 0) {
        setDoc(opened);
        setDisplayOverrides((prev) => {
          const next = { ...prev };
          for (const r of expanded) next[r.id] = 'expanded';
          return next;
        });
        notify(`已展開「${expanded.map((region) => region.label || region.id).join('」「')}」以顯示目標。`);
      }
      setMode('select');
      setSelection(target);
      const rect = svgRef.current?.getBoundingClientRect();
      const box = selectionBox(
        backend.projectVisibleGraph(opened, {
          hierarchyDepth,
          displayOverrides,
          focusedSubmachineId,
          showExternalConnections,
        }),
        target,
      );
      if (rect && box) setViewport((view) => showBox(view, box, rect.width, rect.height));
    },
    [doc, setDoc, notify, setMode, hierarchyDepth, displayOverrides, focusedSubmachineId, showExternalConnections],
  );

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
      const denom = current.view.scale * current.transformScale;
      const moved = (point: Point) => ({
        x: point.x + dx / denom,
        y: point.y + dy / denom,
      });
      if (current.kind === 'node') {
        const to = moved(current.origin);
        setDoc(dragNode(current.doc, current.id, to.x, to.y));
      } else if (current.kind === 'region-circle') {
        const to = moved(current.origin);
        setDoc(backend.moveNode(current.doc, current.id, to.x, to.y));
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
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target instanceof HTMLSelectElement ||
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement)
      ) {
        return;
      }

      const svg = svgRef.current;
      const canvasHasFocus = Boolean(
        svg &&
          (document.activeElement === svg ||
            (document.activeElement instanceof Node && svg.contains(document.activeElement))),
      );

      if (
        canvasHasFocus &&
        event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        ['+', '=', '-', '_'].includes(event.key)
      ) {
        event.preventDefault();
        const rect = svg!.getBoundingClientRect();
        const anchor = { x: rect.width / 2, y: rect.height / 2 };
        setViewport((view) => zoomAt(view, anchor, event.key === '-' || event.key === '_' ? 1 / 1.2 : 1.2));
        return;
      }

      if (
        canvasHasFocus &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        ['1', '2', '3'].includes(event.key)
      ) {
        event.preventDefault();
        setHierarchyDepth(Number(event.key) as 1 | 2 | 3);
        return;
      }

      if (event.key === 'Escape') {
        reset();
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && mode === 'select' && selection) {
        event.preventDefault();
        if (selection.type === 'edge' && selection.waypoint !== null) {
          deleteWaypoint(selection.id, selection.waypoint);
        } else {
          const collapsed = selection.type === 'node' && doc?.regions.some((item) => item.id === selection.id);
          remove(collapsed ? 'region' : selection.type, selection.id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [doc, mode, selection, deleteWaypoint, remove, reset, isActive, setHierarchyDepth]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      const anchor = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      setMenu(null);
      setViewport((view) => zoomAt(view, anchor, Math.exp(-event.deltaY * 0.0015)));
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, []);

  const canvasPoint = (event: { clientX: number; clientY: number }): Point => {
    const rect = svgRef.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const dragStart = (event: { clientX: number; clientY: number }) => ({
    start: { x: event.clientX, y: event.clientY },
    view: viewport,
    moved: false,
  });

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

  const showRegionMenu = (
    event: { clientX: number; clientY: number },
    regionId: string,
    explicitMode?: SubmachineDisplayMode,
  ) => {
    const rawRegion = doc?.regions.find((item) => item.id === regionId);
    if (!rawRegion) return;
    const targetId = rawRegion.role === 'orthogonal-region' ? (rawRegion.parentId ?? regionId) : regionId;
    const targetRegion = doc?.regions.find((item) => item.id === targetId);
    if (!targetRegion) return;
    const currentMode =
      explicitMode ??
      displayOverrides[targetId] ??
      targetRegion.displayMode ??
      (targetRegion.collapsed ? 'collapsed' : 'expanded');
    setMenu({
      ...canvasPoint(event),
      regionId: targetId,
      displayMode: currentMode,
    });
  };

  const nearestMenuBoundary = (point: Point) => {
    const tolerance = BOUNDARY_TOLERANCE_PX / viewport.scale;
    const boundary = nearestRegionBoundary(graph.regions, point, tolerance);
    let nearest = boundary
      ? {
          id: boundary.id,
          mode: boundary.displayMode ?? ('expanded' as SubmachineDisplayMode),
          distance: distanceToBoxBoundary(boundary, point),
        }
      : null;
    for (const node of graph.nodes) {
      if (node.kind !== 'compact-region' && node.kind !== 'collapsed-region') continue;
      const distance = distanceToBoxBoundary(node, point);
      if (distance <= tolerance && (!nearest || distance < nearest.distance)) {
        nearest = {
          id: node.sourceRegionId ?? node.id,
          mode: node.displayMode ?? (node.kind === 'compact-region' ? 'compact' : 'collapsed'),
          distance,
        };
      }
    }
    return nearest;
  };

  const handlers: CanvasHandlers = {
    onBackgroundPointerDown(event) {
      if (event.button !== 0) return;
      focusCanvas();
      setMenu(null);
      if (mode === 'add-state' && doc) {
        const at = screenToWorld(viewport, canvasPoint(event));
        try {
          const created =
            element === 'composite' ? createComposite(doc, at) : createVertex(doc, at, element, direction);
          setDoc(created.doc);
          setSelection({ type: element === 'composite' ? 'region' : 'node', id: created.id });
          setMode('select');
        } catch (error) {
          notify(error instanceof Error ? error.message : String(error));
        }
        return;
      }
      setSelection(null);
      drag.current = { kind: 'pan', ...dragStart(event) };
    },

    onBackgroundContextMenu(event) {
      event.preventDefault();
      const world = screenToWorld(viewport, canvasPoint(event));
      const hit = nearestMenuBoundary(world);
      if (hit) {
        showRegionMenu(event, hit.id, hit.mode);
        return;
      }
      setMenu(null);
    },

    onRegionContextMenu(event, regionId) {
      event.preventDefault();
      event.stopPropagation();
      const world = screenToWorld(viewport, canvasPoint(event));
      const hit = nearestMenuBoundary(world);
      if (hit) {
        showRegionMenu(event, hit.id, hit.mode);
      } else {
        showRegionMenu(event, regionId);
      }
    },

    onRegionPointerDown(event, regionId) {
      if (event.button !== 0) return;
      focusCanvas();
      if (mode === 'add-state') return;
      event.stopPropagation();
      setMenu(null);
      if (mode === 'add-transition') {
        const region = doc?.regions.find((item) => item.id === regionId);
        pickEndpoint(region?.role === 'orthogonal-region' ? (region.parentId ?? regionId) : regionId);
        return;
      }
      setSelection(null);
      drag.current = { kind: 'pan', clickedRegion: regionId, ...dragStart(event) };
    },

    onNodePointerDown(event, node) {
      if (event.button !== 0 || !doc) return;
      event.stopPropagation();
      focusCanvas();
      setMenu(null);
      if (node.kind === 'external-placeholder' || node.kind === 'boundary-proxy') return;
      if (mode === 'add-state') return;
      if (mode === 'add-transition') {
        if (node.kind === 'collapsed-region' || node.kind === 'compact-region') {
          notify('收合或精簡的區域不能當連線端點，請先展開。');
        } else {
          pickEndpoint(node.id);
        }
        return;
      }
      setSelection({ type: 'node', id: node.id });
      const tf = node.coordinateTransform ?? { scale: 1, x: 0, y: 0 };
      const origin = { x: (node.x - tf.x) / tf.scale, y: (node.y - tf.y) / tf.scale };
      drag.current =
        node.kind === 'state'
          ? { kind: 'node', id: node.id, origin, transformScale: tf.scale, doc, ...dragStart(event) }
          : {
              kind: 'region-circle',
              id: node.sourceRegionId ?? node.id,
              origin,
              transformScale: tf.scale,
              doc,
              ...dragStart(event),
            };
    },

    onNodeContextMenu(event, node) {
      event.preventDefault();
      event.stopPropagation();
      const world = screenToWorld(viewport, canvasPoint(event));
      const hit = nearestMenuBoundary(world);
      if (hit) {
        showRegionMenu(event, hit.id, hit.mode);
        return;
      }
      if (node.kind === 'collapsed-region' || node.kind === 'compact-region') {
        showRegionMenu(
          event,
          node.sourceRegionId ?? node.id,
          node.displayMode ?? (node.kind === 'compact-region' ? 'compact' : 'collapsed'),
        );
      } else {
        setMenu(null);
      }
    },

    onEdgePointerDown(event, edge) {
      if (event.button !== 0 || mode !== 'select') return;
      event.stopPropagation();
      focusCanvas();
      setMenu(null);
      setSelection({ type: 'edge', id: edge.id, waypoint: null });
      if (edge.isRedirected) notify('這是收合後改接的連線，展開區域後才能編輯路徑。');
    },

    onEdgeDoubleClick(event, edge) {
      event.stopPropagation();
      const drawn = drawEdges(graph).find((item) => item.edge.id === edge.id);
      if (!doc || !drawn || mode !== 'select' || edge.isRedirected) return;
      const point = screenToWorld(viewport, canvasPoint(event));
      const index = nearestSegmentIndex(drawn.points, point);
      const tf = edge.coordinateTransform ?? { scale: 1, x: 0, y: 0 };
      const modelPoint = { x: (point.x - tf.x) / tf.scale, y: (point.y - tf.y) / tf.scale };
      const modelWaypoints = drawn.waypoints.map((wp) => ({
        x: (wp.x - tf.x) / tf.scale,
        y: (wp.y - tf.y) / tf.scale,
      }));
      setDoc(backend.updateEdgeWaypoints(doc, edge.id, insertAt(modelWaypoints, index, modelPoint)));
      setSelection({ type: 'edge', id: edge.id, waypoint: index });
    },

    onWaypointPointerDown(event, edge, waypoints, index) {
      if (event.button !== 0 || !doc) return;
      event.stopPropagation();
      focusCanvas();
      setMenu(null);
      setSelection({ type: 'edge', id: edge.id, waypoint: index });
      const tf = edge.coordinateTransform ?? { scale: 1, x: 0, y: 0 };
      const modelWaypoints = waypoints.map((wp) => ({
        x: (wp.x - tf.x) / tf.scale,
        y: (wp.y - tf.y) / tf.scale,
      }));
      drag.current = {
        kind: 'waypoint',
        edgeId: edge.id,
        index,
        waypoints: modelWaypoints,
        transformScale: tf.scale,
        doc,
        ...dragStart(event),
      };
    },

    onWaypointContextMenu(event, edge, index) {
      event.preventDefault();
      event.stopPropagation();
      deleteWaypoint(edge.id, index);
    },
  };

  const toggleCollapse = (regionId: string, collapsed: boolean) => {
    if (!doc) return;
    setDoc(backend.toggleRegionCollapse(doc, regionId, collapsed));
    setDisplayOverrides((prev) => ({ ...prev, [regionId]: collapsed ? 'collapsed' : 'expanded' }));
    setSelection(null);
    setMode('select');
  };

  const runMenuAction = (action: ContextAction) => {
    if (!doc || !menu) return;
    if (action === 'open-window') {
      navOptions.onOpenSubmachine?.(menu.regionId);
      setMenu(null);
      return;
    }
    const modeByAction: Record<Exclude<ContextAction, 'open-window'>, SubmachineDisplayMode> = {
      collapse: 'collapsed',
      expand: 'expanded',
      fade: 'faded',
      hide: 'hidden',
      restore: 'expanded',
      compact: 'compact',
      'expand-full': 'expanded',
    };
    const nextMode = modeByAction[action];
    setDisplayOverrides((prev) => ({ ...prev, [menu.regionId]: nextMode }));
    setSelection(null);
    setMode('select');
    setMenu(null);
  };

  const toggleExternalConnections = () => {
    setShowExternalConnections((prev) => !prev);
  };

  return {
    svgRef,
    graph,
    viewport,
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
    viewState,
    setViewState,
    setHierarchyDepth,
    focusedSubmachineId,
    showExternalConnections,
    toggleExternalConnections,
    remove,
    reveal,
    handlers,
    fitToView,
    zoomBy,
    reset,
  };
}
