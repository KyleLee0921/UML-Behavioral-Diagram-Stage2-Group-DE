import { describe, expect, it } from 'vitest';
import order from '../../fixtures/order-workspace.json';
import { backend } from '../../src/editor/backend';
import { defaultView, documentForSave, newId, persistSharedDocument, persistWindowView, readWindowBootstrap } from '../../src/editor/windowSession';
import { openExternalGraph } from '../../src/editor/session';
import { projectVisibleGraph, unprojectPoint } from '../../src/model/visibleProjection';

describe('D&E navigation in the Stage 2 state machine', () => {
  it('projects alternate display modes without changing the loaded geometry or transition endpoints', () => {
    const { doc, comparison } = openExternalGraph(JSON.stringify(order));
    expect(comparison).toBeNull();
    const expanded = projectVisibleGraph(doc);
    const collapsed = projectVisibleGraph(doc, { hierarchyDepth: 1 });
    const proxy = collapsed.nodes.find(node => node.id === 'order');
    expect(proxy).toMatchObject({ kind: 'collapsed-region', width: 120, height: 50 });
    const crossing = collapsed.edges.filter(edge => edge.isRedirected);
    expect(crossing).toHaveLength(6);
    expect(crossing.every(edge => edge.displaySource === 'order' || edge.displayTarget === 'order')).toBe(true);
    const hidden = projectVisibleGraph(doc, { displayOverrides: { order: 'hidden' } });
    expect(hidden.regions.find(region => region.id === 'order')).toMatchObject({ width: 672, height: 414 });
    expect(hidden.nodes.some(node => node.id === 'authorize')).toBe(false);
    const faded = projectVisibleGraph(doc, { displayOverrides: { order: 'faded' } });
    expect(faded.nodes.find(node => node.id === 'authorize')?.opacity).toBeLessThan(1);
    const compact = projectVisibleGraph(doc, { displayOverrides: { order: 'compact', payment: 'compact' } });
    const authorize = compact.nodes.find(node => node.id === 'authorize')!;
    const original = doc.nodes.find(node => node.id === authorize.id)!;
    expect(authorize.width).toBeLessThan(original.width);
    expect(unprojectPoint(authorize, authorize.coordinateTransform).x).toBeCloseTo(original.x);
    expect(projectVisibleGraph(doc)).toEqual(expanded);
    expect(doc.edges.map(({ source, target, waypoints }) => ({ source, target, waypoints }))).toEqual(
      order.edges.map(({ source, target, waypoints }) => ({ source, target, waypoints })),
    );
  });

  it('opens focused submachines with independent settings and exports through the Stage 2 contract', () => {
    const doc = backend.loadSavedDocument(order);
    const main = { ...defaultView(), displayOverrides: { order: 'collapsed' as const } };
    const child = { ...defaultView('order'), viewport: { x: 80, y: -20, scale: 2 } };
    const focused = projectVisibleGraph(doc, child);
    expect(focused.nodes.filter(node => node.external)).toHaveLength(6);
    expect(focused.edges.filter(edge => edge.isPeripheral)).toHaveLength(6);
    expect(projectVisibleGraph(doc, { ...child, showExternalConnections: false }).nodes.some(node => node.external)).toBe(false);

    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    const docId = newId();
    persistSharedDocument(storage, docId, doc);
    persistWindowView(storage, docId, 'main', main);
    persistWindowView(storage, docId, 'child', child);
    const query = (view: string) => new URLSearchParams({ smdDoc: docId, smdView: view }).toString();
    expect(readWindowBootstrap(query('main'), storage).view).toEqual({ ...main, focusedSubmachineId: undefined });
    expect(readWindowBootstrap(query('child'), storage).view).toEqual(child);
    const json = backend.exportDocument(documentForSave(doc, { main, child }, 'child'));
    expect(JSON.parse(json)).toMatchObject({ format: 'state-machine-diagram', schemaVersion: '1.1' });
    const restored = openExternalGraph(json).doc;
    expect(restored.presentation?.activeViewId).toBe('child');
    expect(restored.presentation?.views.child).toEqual(child);
    expect(restored.nodes).toEqual(doc.nodes);
    expect(restored.edges).toEqual(doc.edges);
  });

  it('normalizes alternate D&E save fields and removes deleted regions from saved view preferences', () => {
    const legacy = { ...order, navigation: { version: 1, activeWindowId: 'previous', windows: {
      previous: { ...defaultView(), focusRegionId: 'payment', modeOverrides: { order: 'faded' } },
    } } };
    const doc = backend.loadSavedDocument(legacy);
    expect(doc.presentation?.views.previous).toMatchObject({
      focusedSubmachineId: 'payment', displayOverrides: { order: 'faded' },
    });
    const main = doc.presentation!.views.previous;
    const withoutOrder = backend.removeElement(doc, 'order', 'region');
    const restored = backend.loadSavedDocument(backend.exportDocument(documentForSave(withoutOrder, { main }, 'main')));
    expect(restored.presentation?.views.main?.focusedSubmachineId).toBeUndefined();
    expect(restored.presentation?.views.main?.displayOverrides).toEqual({});
  });
});
