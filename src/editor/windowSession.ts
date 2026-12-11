import { MAX_DIAGRAM_ZOOM } from '../types/graph';
import type { DiagramViewState, StateMachineDocument } from '../types/graph';
import { exportDocument, loadSavedDocument } from '../model/serialization';

export const DOCUMENT_STORAGE_PREFIX = 'hierarchical-smd:document:';
export const VIEW_STORAGE_PREFIX = 'hierarchical-smd:view:';

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface WindowBootstrap {
  sessionId: string;
  viewId: string;
  focusedSubmachineId?: string;
  document: StateMachineDocument | null;
  view: DiagramViewState;
  hasSavedView: boolean;
}

export function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `view-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function defaultView(focusedSubmachineId?: string): DiagramViewState {
  return {
    viewport: { x: 0, y: 0, scale: 1 },
    hierarchyDepth: 3,
    focusedSubmachineId,
    showExternalConnections: true,
    displayOverrides: {},
  };
}

export function parseStoredView(raw: unknown, document: StateMachineDocument | null): DiagramViewState | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const viewport = value.viewport;
  if (!viewport || typeof viewport !== 'object') return null;
  const box = viewport as Record<string, unknown>;
  if (![box.x, box.y, box.scale].every((part) => typeof part === 'number' && Number.isFinite(part))) return null;
  if ((box.scale as number) <= 0 || (box.scale as number) > MAX_DIAGRAM_ZOOM) return null;
  if (![1, 2, 3].includes(value.hierarchyDepth as number) || typeof value.showExternalConnections !== 'boolean') return null;
  if (!value.displayOverrides || typeof value.displayOverrides !== 'object' || Array.isArray(value.displayOverrides)) return null;
  const validIds = new Set(document?.regions.flatMap((region) => [region.id, region.submachineId ?? region.id]) ?? []);
  const modes = ['expanded', 'collapsed', 'faded', 'hidden', 'compact'];
  const displayOverrides: Record<string, DiagramViewState['displayOverrides'][string]> = Object.create(null);
  for (const [id, mode] of Object.entries(value.displayOverrides)) {
    if ((document && !validIds.has(id)) || !modes.includes(mode as string)) return null;
    displayOverrides[id] = mode as DiagramViewState['displayOverrides'][string];
  }
  const focusedSubmachineId = typeof value.focusedSubmachineId === 'string' ? value.focusedSubmachineId : undefined;
  if (focusedSubmachineId && document && !document.regions.some((region) => region.id === focusedSubmachineId)) return null;
  return {
    viewport: { x: box.x as number, y: box.y as number, scale: box.scale as number },
    hierarchyDepth: value.hierarchyDepth as 1 | 2 | 3,
    focusedSubmachineId,
    showExternalConnections: value.showExternalConnections,
    displayOverrides,
  };
}

export function readWindowBootstrap(search: string, storage: KeyValueStorage | null): WindowBootstrap {
  const params = new URLSearchParams(search);
  const sessionId = params.get('smdDoc') || newId();
  const viewId = params.get('smdView') || `main-${sessionId}`;
  let focusedSubmachineId = params.get('submachine') || undefined;
  let document: StateMachineDocument | null = null;
  const read = (key: string) => { try { return storage?.getItem(key) ?? null; } catch { return null; } };
  const storedDocument = read(`${DOCUMENT_STORAGE_PREFIX}${sessionId}`);
  if (storedDocument) {
    try { document = loadSavedDocument(storedDocument); } catch { /* Ignore a damaged shared snapshot and let the editor load a file/preset. */ }
  }
  if (focusedSubmachineId && (!document || !document.regions.some((region) => region.id === focusedSubmachineId))) {
    focusedSubmachineId = undefined;
  }

  let view: DiagramViewState | undefined;
  const storedView = read(`${VIEW_STORAGE_PREFIX}${sessionId}:${viewId}`);
  if (storedView && document) {
    try {
      view = parseStoredView(JSON.parse(storedView), document) ?? undefined;
    } catch {
      // A damaged view preference should not prevent the underlying graph opening.
    }
  }
  const views = document?.presentation?.views;
  if (views && Object.hasOwn(views, viewId)) view ??= views[viewId];
  if (view && focusedSubmachineId && view.focusedSubmachineId !== focusedSubmachineId) {
    view = { ...view, focusedSubmachineId };
  }
  return { sessionId, viewId, focusedSubmachineId: view?.focusedSubmachineId ?? focusedSubmachineId,
    document, view: view ?? defaultView(focusedSubmachineId), hasSavedView: Boolean(view) };
}

export function persistSharedDocument(storage: KeyValueStorage, sessionId: string, document: StateMachineDocument): void {
  storage.setItem(`${DOCUMENT_STORAGE_PREFIX}${sessionId}`, exportDocument(pruneSavedViews(document)));
}

export function persistWindowView(storage: KeyValueStorage, sessionId: string, viewId: string, view: DiagramViewState): void {
  storage.setItem(`${VIEW_STORAGE_PREFIX}${sessionId}:${viewId}`, JSON.stringify(view));
}

export function makeSubmachineWindowUrl(currentHref: string, sessionId: string, viewId: string, regionId: string): string {
  const url = new URL(currentHref);
  const params = url.protocol === 'file:' ? new URLSearchParams() : url.searchParams;
  params.set('smdDoc', sessionId);
  params.set('smdView', viewId);
  params.set('submachine', regionId);
  if (url.protocol === 'file:') url.hash = params.toString();
  return url.toString();
}

export function documentForSave(document: StateMachineDocument, views: Record<string, DiagramViewState>, activeViewId?: string): StateMachineDocument {
  return {
    ...document,
    presentation: {
      version: 1,
      views: Object.fromEntries(Object.entries({ ...(document.presentation?.views ?? {}), ...views })
        .map(([id, view]) => [id, sanitizeView(view, document)])),
      ...(activeViewId ? { activeViewId } : {}),
    },
  };
}

export function getBrowserStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

/** Save still works if the browser restricts storage or a single view is damaged. */
export function collectViews(storage: Storage | null, sessionId: string, doc: StateMachineDocument) {
  const views: Record<string, DiagramViewState> = Object.create(null);
  if (!storage) return views;
  const prefix = `${VIEW_STORAGE_PREFIX}${sessionId}:`;
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith(prefix)) continue;
      try {
        const view = parseStoredView(JSON.parse(storage.getItem(key) ?? 'null'), doc);
        if (view) views[key.slice(prefix.length)] = view;
      } catch { /* Skip only this entry. */ }
    }
  } catch { /* Keep the current view, supplied separately by the caller. */ }
  return views;
}

/** Structural edits can remove regions referenced by saved or live views. */
export function sanitizeView(view: DiagramViewState, doc: StateMachineDocument): DiagramViewState {
  const ids = new Set(doc.regions.flatMap(region => [region.id, region.submachineId ?? region.id]));
  return {
    ...view,
    focusedSubmachineId: doc.regions.some(region => region.id === view.focusedSubmachineId)
      ? view.focusedSubmachineId : undefined,
    displayOverrides: Object.fromEntries(Object.entries(view.displayOverrides).filter(([id]) => ids.has(id))),
  };
}

function pruneSavedViews(doc: StateMachineDocument): StateMachineDocument {
  return doc.presentation ? documentForSave(doc, {}, doc.presentation.activeViewId) : doc;
}
