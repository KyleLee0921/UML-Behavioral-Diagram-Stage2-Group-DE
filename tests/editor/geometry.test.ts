import { describe, expect, it } from 'vitest';
import {
  clipToOutline,
  contentBoxes,
  drawEdges,
  fitViewport,
  nearestSegmentIndex,
  screenToWorld,
  zoomAt,
} from '../../src/editor/geometry';
import { MAX_DIAGRAM_ZOOM, type VisibleNode, type VisibleRegion } from '../../src/types/graph';

const box: VisibleNode = { id: 'n', kind: 'state', x: 0, y: 0, width: 100, height: 40, regionId: null };
const circle: VisibleNode = {
  id: 'r',
  kind: 'collapsed-region',
  x: 0,
  y: 0,
  width: 72,
  height: 72,
  radius: 36,
  regionId: null,
};

describe('clipToOutline', () => {
  it('stops at the side of a rectangle that faces the target', () => {
    expect(clipToOutline(box, { x: 250, y: 20 })).toEqual({ x: 100, y: 20 });
    const below = clipToOutline(box, { x: 50, y: 200 });
    expect(below.x).toBeCloseTo(50);
    expect(below.y).toBeCloseTo(40);
  });

  it('stops at the rim of a collapsed-region circle', () => {
    expect(clipToOutline(circle, { x: 200, y: 36 })).toEqual({ x: 72, y: 36 });
  });

  it('clips UML pseudostates, final circles, fork bars, terminate, and VisibleRegion composite outlines', () => {
    const choice: VisibleNode = {
      id: 'ch',
      kind: 'state',
      umlKind: 'pseudostate',
      pseudostateKind: 'choice',
      x: 0,
      y: 0,
      width: 24,
      height: 24,
      regionId: null,
    };
    const diagChoice = clipToOutline(choice, { x: 112, y: 112 });
    expect(Math.abs(diagChoice.x - 12) / 12 + Math.abs(diagChoice.y - 12) / 12).toBeCloseTo(1, 6);

    const finalNode: VisibleNode = {
      id: 'fn',
      kind: 'state',
      umlKind: 'final',
      x: 0,
      y: 0,
      width: 24,
      height: 24,
      regionId: null,
    };
    const hitFinal = clipToOutline(finalNode, { x: 200, y: 12 });
    expect(hitFinal.x).toBeCloseTo(12 + 24 * 0.48, 6);
    expect(hitFinal.y).toBeCloseTo(12, 6);

    const termNode: VisibleNode = {
      id: 'tm',
      kind: 'state',
      umlKind: 'pseudostate',
      pseudostateKind: 'terminate',
      x: 10,
      y: 20,
      width: 24,
      height: 24,
      regionId: null,
    };
    expect(clipToOutline(termNode, { x: 200, y: 300 })).toEqual({ x: 22, y: 32 });

    const region: VisibleRegion = {
      id: 'comp',
      label: 'Operating',
      parentId: null,
      role: 'composite',
      x: 0,
      y: 0,
      width: 200,
      height: 120,
    };
    expect(clipToOutline(region, { x: 500, y: 60 })).toEqual({ x: 200, y: 60 });
  });
});

describe('viewport', () => {
  it('keeps the point under the cursor fixed while zooming, within limits', () => {
    const view = { x: 10, y: 20, scale: 1 };
    const anchor = { x: 200, y: 100 };
    const zoomed = zoomAt(view, anchor, 2);
    expect(screenToWorld(zoomed, anchor)).toEqual(screenToWorld(view, anchor));
    expect(zoomAt(view, anchor, 10000).scale).toBe(MAX_DIAGRAM_ZOOM);
    expect(zoomAt(view, anchor, 0.001).scale).toBe(0.02);
  });

  it('centers content and shrinks it to fit without enlarging it', () => {
    expect(fitViewport([{ x: 0, y: 0, width: 100, height: 100 }], 500, 300)).toEqual({ x: 200, y: 100, scale: 1 });
    expect(fitViewport([{ x: 0, y: 0, width: 808, height: 100 }], 500, 300).scale).toBe(0.5);
  });

  it('fits a bend that was dragged far outside every state', () => {
    const graph = {
      nodes: [box, { ...box, id: 'm', x: 480 }],
      regions: [],
      edges: [
        {
          id: 'e',
          originalSource: 'n',
          originalTarget: 'm',
          displaySource: 'n',
          displayTarget: 'm',
          waypoints: [{ x: 300, y: -500 }],
          isRedirected: false,
        },
      ],
    };
    const view = fitViewport(contentBoxes(graph), 600, 300);
    const bendOnScreen = -500 * view.scale + view.y;
    expect(bendOnScreen).toBeGreaterThanOrEqual(0);
    expect(bendOnScreen).toBeLessThanOrEqual(300);
  });

  it('shrinks below 0.2 when fitting a very large graph so all nodes stay in view', () => {
    const huge = Array.from({ length: 200 }, (_, i) => ({
      x: i * 180,
      y: (i % 5) * 120,
      width: 120,
      height: 50,
    }));
    const view = fitViewport(huge, 1000, 600);
    expect(view.scale).toBeLessThan(0.2);
    const rightmostOnScreen = (199 * 180 + 120) * view.scale + view.x;
    expect(rightmostOnScreen).toBeLessThanOrEqual(1000);
    // Zooming out clamps smoothly down to 0.02 without jumping back up
    const zoomedOut = zoomAt(view, { x: 500, y: 300 }, 0.5);
    expect(zoomedOut.scale).toBe(0.02);
    expect(zoomAt(zoomedOut, { x: 500, y: 300 }, 0.5).scale).toBe(0.02);
    // Zooming in smoothly increases scale
    expect(zoomAt(view, { x: 500, y: 300 }, 2).scale).toBeGreaterThan(view.scale);
  });
});

describe('edges', () => {
  it('finds the segment a new bend belongs to', () => {
    const line = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
    ];
    expect(nearestSegmentIndex(line, { x: 40, y: 5 })).toBe(0);
    expect(nearestSegmentIndex(line, { x: 98, y: 60 })).toBe(1);
  });

  it('draws opposite redirected edges apart without changing their data', () => {
    const other: VisibleNode = { ...box, id: 'm', x: 300 };
    const redirected = (id: string, from: string, to: string) => ({
      id,
      originalSource: from,
      originalTarget: to,
      displaySource: from,
      displayTarget: to,
      waypoints: [],
      isRedirected: true,
    });
    const [there, back] = drawEdges({
      nodes: [box, other],
      regions: [],
      edges: [redirected('a', 'n', 'm'), redirected('b', 'm', 'n')],
    });
    expect(there.points[1].y).not.toBe(back.points[1].y);
    expect(there.waypoints).toEqual([]);
    expect(back.waypoints).toEqual([]);
  });

  it('gives a self-loop without waypoints a visible loop', () => {
    const [drawn] = drawEdges({
      nodes: [box],
      regions: [],
      edges: [
        {
          id: 'e',
          originalSource: 'n',
          originalTarget: 'n',
          displaySource: 'n',
          displayTarget: 'n',
          waypoints: [],
          isRedirected: false,
        },
      ],
    });
    expect(drawn.waypoints).toHaveLength(2);
    expect(drawn.waypoints.every((point) => point.y < box.y)).toBe(true);
  });

  it('draws edges connected to composite regions, clamps fork/join ports, and includes shifted label boxes in contentBoxes', () => {
    const forkNode: VisibleNode = {
      id: 'fk',
      kind: 'state',
      umlKind: 'pseudostate',
      pseudostateKind: 'fork',
      x: 0,
      y: 100,
      width: 14,
      height: 48,
      regionId: null,
    };
    const composite: VisibleRegion = {
      id: 'operating',
      label: 'Operating',
      parentId: null,
      role: 'composite',
      x: 200,
      y: 60,
      width: 160,
      height: 120,
    };
    const graph = {
      nodes: [forkNode],
      regions: [composite],
      edges: [
        {
          id: 'e1',
          originalSource: 'fk',
          originalTarget: 'operating',
          displaySource: 'fk',
          displayTarget: 'operating',
          waypoints: [{ x: 100, y: 112 }],
          triggers: ['start'],
          guard: 'ready',
          labelOffset: { x: 15, y: -10 },
          isRedirected: false,
        },
      ],
    };
    const [drawn] = drawEdges(graph);
    expect(drawn.points[0].y).toBeCloseTo(112, 6);
    expect(drawn.points[drawn.points.length - 1].x).toBeCloseTo(200, 6);
    expect(drawn.labelLines).toEqual(['start [ready]']);
    expect(drawn.labelBox).toBeDefined();

    const [withoutOffset] = drawEdges({
      ...graph,
      edges: [{ ...graph.edges[0], labelOffset: undefined }],
    });
    expect(drawn.labelBox!.x - withoutOffset.labelBox!.x).toBeCloseTo(15, 6);
    expect(drawn.labelBox!.y - withoutOffset.labelBox!.y).toBeCloseTo(-10, 6);

    const allBoxes = contentBoxes(graph);
    expect(allBoxes).toContainEqual(drawn.labelBox);
  });
});
