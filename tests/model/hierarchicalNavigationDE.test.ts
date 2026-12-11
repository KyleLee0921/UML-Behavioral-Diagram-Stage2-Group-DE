import { describe, expect, it } from 'vitest';
import { captureLocalLayouts, moveNode, setRegionDisplayMode } from '../../src/model/graphModel';
import { exportDocument, loadSavedDocument } from '../../src/model/serialization';
import { projectVisibleGraph } from '../../src/model/visibleProjection';
import { distanceToBoxBoundary, nearestRegionBoundary } from '../../src/editor/geometry';
import {
  documentForSave,
  makeSubmachineWindowUrl,
  persistSharedDocument,
  persistWindowView,
  readWindowBootstrap,
  defaultView,
  type KeyValueStorage,
} from '../../src/editor/windowSession';
import type { StateMachineDocument } from '../../src/types/graph';

function makeThreeLevelDoc(): StateMachineDocument {
  return captureLocalLayouts({
    schemaVersion: '1.1',
    layoutApplied: true,
    nodes: [
      { id: 'idle', label: 'Idle', x: 0, y: 120, width: 120, height: 50, regionId: null },
      { id: 'retry', label: 'Retry', x: 0, y: 220, width: 120, height: 50, regionId: null },
      { id: 'val', label: 'Validate', x: 240, y: 120, width: 120, height: 50, regionId: 'r_order' },
      { id: 'calc', label: 'Calculate', x: 430, y: 120, width: 120, height: 50, regionId: 'r_pay' },
      { id: 'auth', label: 'Authorize', x: 620, y: 120, width: 120, height: 50, regionId: 'r_settle' },
      { id: 'tx', label: 'Transfer', x: 780, y: 120, width: 120, height: 50, regionId: 'r_settle' },
      { id: 'shipped', label: 'Shipped', x: 1060, y: 120, width: 120, height: 50, regionId: null },
      { id: 'cancelled', label: 'Cancelled', x: 1060, y: 220, width: 120, height: 50, regionId: null },
    ],
    edges: [
      { id: 'in1', source: 'idle', target: 'val', label: 'submit', waypoints: [] },
      { id: 'in2', source: 'idle', target: 'calc', label: 'express', waypoints: [] },
      { id: 'in3', source: 'retry', target: 'auth', label: 'retry_pay', waypoints: [] },
      { id: 'e1', source: 'val', target: 'calc', label: 'ok', waypoints: [] },
      { id: 'e2', source: 'calc', target: 'auth', label: 'invoice', waypoints: [] },
      { id: 'e3', source: 'auth', target: 'tx', label: 'clear', waypoints: [{ x: 755, y: 145 }] },
      { id: 'out1', source: 'tx', target: 'shipped', label: 'dispatch', waypoints: [] },
      { id: 'out2', source: 'val', target: 'cancelled', label: 'invalid', waypoints: [] },
      { id: 'out3', source: 'auth', target: 'cancelled', label: 'declined', waypoints: [] },
    ],
    regions: [
      { id: 'r_order', submachineId: 'SM-ORDER', label: 'ProcessOrder', parentId: null, x: 200, y: 40, width: 780, height: 220, collapsed: false },
      { id: 'r_pay', submachineId: 'SM-PAY', label: 'Payment', parentId: 'r_order', x: 400, y: 65, width: 550, height: 170, collapsed: false },
      { id: 'r_settle', submachineId: 'SM-SETTLE', label: 'Settlement', parentId: 'r_pay', x: 590, y: 90, width: 335, height: 120, collapsed: false },
    ],
  });
}

class MemStorage implements KeyValueStorage {
  private map = new Map<string, string>();
  getItem(key: string) { return this.map.get(key) ?? null; }
  setItem(key: string, value: string) { this.map.set(key, value); }
}

describe('Groups D&E Hierarchical Navigation in Stage 2 Unified App', () => {
  it('supports collapse, expand, fade, hidden, and recursive compact modes without mutating model', () => {
    const doc = makeThreeLevelDoc();
    const before = structuredClone(doc);

    const collapsed = projectVisibleGraph(doc, { displayOverrides: { r_order: 'collapsed' } });
    expect(collapsed.nodes.find((n) => n.id === 'r_order')?.kind).toBe('collapsed-region');
    expect(collapsed.edges.filter((e) => e.displayTarget === 'r_order')).toHaveLength(3);
    expect(collapsed.edges.filter((e) => e.displaySource === 'r_order')).toHaveLength(3);

    const faded = projectVisibleGraph(doc, { displayOverrides: { r_pay: 'faded' } });
    expect(faded.regions.find((r) => r.id === 'r_pay')?.displayMode).toBe('faded');
    expect(faded.nodes.find((n) => n.id === 'calc')?.opacity).toBe(0.24);
    expect(faded.nodes.find((n) => n.id === 'val')?.opacity).toBe(1);

    const hidden = projectVisibleGraph(doc, { displayOverrides: { r_pay: 'hidden' } });
    expect(hidden.regions.find((r) => r.id === 'r_pay')?.width).toBe(550);
    expect(hidden.nodes.some((n) => n.id === 'calc')).toBe(false);
    expect(hidden.nodes.find((n) => n.id === 'r_pay')?.kind).toBe('boundary-proxy');

    const compact = projectVisibleGraph(doc, { displayOverrides: { r_order: 'compact', r_pay: 'compact' } });
    const outer = compact.nodes.find((n) => n.id === 'r_order')!;
    const inner = compact.nodes.find((n) => n.id === 'r_pay')!;
    const deep = compact.nodes.find((n) => n.id === 'auth')!;
    expect(outer.kind).toBe('compact-region');
    expect(inner.kind).toBe('compact-region');
    expect(deep.coordinateTransform!.scale).toBeLessThan(inner.coordinateTransform!.scale);
    expect(doc).toEqual(before);
  });

  it('controls hierarchy depths 1, 2, 3 and focused submachine external placeholders', () => {
    const doc = makeThreeLevelDoc();
    expect(projectVisibleGraph(doc, { hierarchyDepth: 1 }).nodes.some((n) => n.id === 'val')).toBe(false);
    expect(projectVisibleGraph(doc, { hierarchyDepth: 2 }).nodes.some((n) => n.id === 'val')).toBe(true);
    expect(projectVisibleGraph(doc, { hierarchyDepth: 2 }).nodes.some((n) => n.id === 'calc')).toBe(false);
    expect(projectVisibleGraph(doc, { hierarchyDepth: 3 }).nodes.some((n) => n.id === 'calc')).toBe(true);

    const focused = projectVisibleGraph(doc, {
      focusedSubmachineId: 'r_order',
      hierarchyDepth: 3,
      showExternalConnections: true,
    });
    expect(focused.nodes.filter((n) => n.kind === 'external-placeholder')).toHaveLength(6);
    expect(focused.edges.filter((e) => e.isPeripheral)).toHaveLength(6);

    const focusedHiddenExt = projectVisibleGraph(doc, {
      focusedSubmachineId: 'r_order',
      hierarchyDepth: 3,
      showExternalConnections: false,
    });
    expect(focusedHiddenExt.nodes.some((n) => n.kind === 'external-placeholder')).toBe(false);
  });

  it('persists multi-window presentation state and boundary hit-testing accurately', () => {
    const doc = setRegionDisplayMode(makeThreeLevelDoc(), 'r_pay', 'faded');
    const storage = new MemStorage();
    const main = readWindowBootstrap('', storage);
    persistSharedDocument(storage, main.sessionId, doc);
    persistWindowView(storage, main.sessionId, main.viewId, {
      ...defaultView(),
      viewport: { x: 20, y: -10, scale: 1.5 },
      hierarchyDepth: 2,
      displayOverrides: { r_order: 'hidden' },
    });

    const childUrl = makeSubmachineWindowUrl('http://localhost:5173/', main.sessionId, 'child-1', 'r_order');
    const child = readWindowBootstrap(new URL(childUrl).search, storage);
    expect(child.sessionId).toBe(main.sessionId);
    expect(child.focusedSubmachineId).toBe('r_order');
    expect(child.document?.regions.find((r) => r.id === 'r_pay')?.displayMode).toBe('faded');

    const saved = documentForSave(doc, { [main.viewId]: { ...defaultView(), hierarchyDepth: 2 } }, main.viewId);
    const reloaded = loadSavedDocument(exportDocument(saved));
    expect(reloaded.presentation?.activeViewId).toBe(main.viewId);
    expect(reloaded.presentation?.views[main.viewId].hierarchyDepth).toBe(2);

    const vis = projectVisibleGraph(doc);
    expect(distanceToBoxBoundary(vis.regions[0], { x: 203, y: 100 })).toBe(3);
    expect(nearestRegionBoundary(vis.regions, { x: 203, y: 100 }, 6)?.id).toBe('r_order');

    const moved = moveNode(doc, 'r_order', 100, 100);
    expect(moved.regions.find((r) => r.id === 'r_order')?.x).toBe(200);
  });
});
