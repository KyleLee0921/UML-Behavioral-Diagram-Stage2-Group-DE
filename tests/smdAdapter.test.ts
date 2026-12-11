import { expect, it } from 'vitest';
import { backend } from '../src/editor/backend';
import { presets, openPreset } from '../src/editor/presets';
import { computeUmlNodeSize } from '../src/editor/umlGeometry';
import sample from '../fixtures/uml-submachine-internal.smd.json';
import symbols from '../fixtures/uml-pseudostates.smd.json';

it.each(presets.filter((p) => p.name.endsWith('.smd.json')))('imports and restores $name', (preset) => {
  const raw = backend.importExternalGraph(preset.data);
  expect(raw.layoutApplied).toBe(false);
  expect(backend.validateUmlDocument(raw)).toEqual([]);
  for (const n of raw.nodes) expect(n).toMatchObject(computeUmlNodeSize(n));
  const { doc } = openPreset(preset);
  expect(backend.loadSavedDocument(backend.exportDocument(doc))).toEqual(doc);
});

it('includes every pseudostate in the symbol example', () => {
  const doc = backend.importExternalGraph(JSON.stringify(symbols));
  expect(new Set(doc.nodes.map((n) => n.pseudostateKind).filter(Boolean)).size).toBe(10);
  expect(doc.nodes.some((n) => n.umlKind === 'final')).toBe(true);
});

it('flattens anonymous wrappers and preserves named lanes, submachines and internal events', () => {
  const doc = backend.importExternalGraph(sample);
  expect(doc.regions.map((r) => r.id)).toEqual(['running', 'control-region', 'monitor-region']);
  expect(doc.nodes.find((n) => n.id === 'anonymous-monitor')).toMatchObject({ anonymous: true, label: '' });
  expect(doc.nodes.find((n) => n.id === 'controller')).toMatchObject({
    regionId: 'control-region',
    submachine: { id: 'motor-controller-v1' },
    behaviors: { defer: ['pause'] },
    internalTransitions: [{ guard: 'dataValid && ready', sourceInteractionId: 'sensor-sample' }],
  });
});

it('keeps separate root regions and resolves forward references', () => {
  const doc = backend.importExternalGraph({
    schemaVersion: '0.1.0-draft',
    id: 'm',
    regions: [
      {
        id: 'a',
        vertices: [{ id: 'x', kind: 'state' }],
        transitions: [{ id: 'e', sourceId: 'x', targetId: 'y', sourceText: 'go' }],
      },
      { id: 'b', vertices: [{ id: 'y', kind: 'state' }], transitions: [] },
    ],
  });
  expect(doc.regions.map((r) => r.role)).toEqual(['orthogonal-region', 'orthogonal-region']);
  expect(doc.edges[0].sourceText).toBe('go');
  expect(backend.validateUmlDocument(doc)[0].code).toBe('uml-cross-root-region');
});

it('rejects broken references, duplicate IDs and malformed UML data', () => {
  const bad = structuredClone(sample);
  bad.regions[0].transitions[0].targetId = 'missing';
  expect(() => backend.importExternalGraph(bad)).toThrow(/endpoint/);
  expect(() =>
    backend.importExternalGraph({ ...sample, regions: [...sample.regions, ...sample.regions] }),
  ).toThrow(/Duplicate/);
  expect(() => backend.importExternalGraph({ nodes: [{ id: 'x', behaviors: { entry: 1 } }], edges: [] })).toThrow(
    /entry/,
  );
});

it('validates the machine display name using the same type as region and vertex names', () => {
  expect(() => backend.importExternalGraph({ ...sample, displayName: 42 })).toThrow(/displayName/);
  const named = backend.importExternalGraph({ ...sample, displayName: '整合狀態機' });
  expect(named.metadata?.displayName).toBe('整合狀態機');
});
