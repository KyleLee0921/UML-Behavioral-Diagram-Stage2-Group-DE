import { MAX_DIAGRAM_ZOOM, type DiagramViewState, type StateMachineDocument } from '../types/graph';
import { exportDocument, loadSavedDocument } from '../model/serialization';

export const DOCUMENT_STORAGE_PREFIX = 'hierarchical-smd:document:';
export const VIEW_STORAGE_PREFIX = 'hierarchical-smd:view:';

export interface KeyValueStorage {
  readonly length?: number;
  key?(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface WindowBootstrap {
  sessionId: string;
  viewId: string;
  focusedSubmachineId?: string;
  document: StateMachineDocument | null;
  view: DiagramViewState;
  hasStoredView: boolean;
}

export function createSessionId(prefix = 'doc'): string {
  return `${prefix}-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`}`;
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

export function parseStoredView(
  raw: unknown,
  document: StateMachineDocument | null,
): DiagramViewState | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const viewport = value.viewport;
  if (!viewport || typeof viewport !== 'object') return null;
  const box = viewport as Record<string, unknown>;
  if (![box.x, box.y, box.scale].every((part) => typeof part === 'number' && Number.isFinite(part))) {
    return null;
  }
  if ((box.scale as number) <= 0 || (box.scale as number) > MAX_DIAGRAM_ZOOM) return null;
  if (![1, 2, 3].includes(value.hierarchyDepth as number) || typeof value.showExternalConnections !== 'boolean') {
    return null;
  }
  if (!value.displayOverrides || typeof value.displayOverrides !== 'object' || Array.isArray(value.displayOverrides)) {
    return null;
  }
  const validIds = new Set(document?.regions.flatMap((r) => [r.id, r.submachineId ?? r.id]) ?? []);
  const modes = ['expanded', 'collapsed', 'faded', 'hidden', 'compact'];
  const displayOverrides: Record<string, DiagramViewState['displayOverrides'][string]> = {};
  for (const [id, mode] of Object.entries(value.displayOverrides)) {
    if ((validIds.size && !validIds.has(id)) || !modes.includes(mode as string)) return null;
    displayOverrides[id] = mode as DiagramViewState['displayOverrides'][string];
  }
  const focusedSubmachineId =
    typeof value.focusedSubmachineId === 'string' ? value.focusedSubmachineId : undefined;
  if (focusedSubmachineId && document && !document.regions.some((r) => r.id === focusedSubmachineId)) {
    return null;
  }
  return {
    viewport: { x: box.x as number, y: box.y as number, scale: box.scale as number },
    hierarchyDepth: value.hierarchyDepth as 1 | 2 | 3,
    focusedSubmachineId,
    showExternalConnections: value.showExternalConnections,
    displayOverrides,
  };
}

export function readWindowBootstrap(search: string, storage: KeyValueStorage): WindowBootstrap {
  const params = new URLSearchParams(search);
  const sessionId = params.get('smdDoc') || createSessionId('doc');
  const viewId = params.get('smdView') || `main-${sessionId}`;
  let focusedSubmachineId = params.get('submachine') || undefined;
  let document: StateMachineDocument | null = null;

  try {
    const storedDoc = storage.getItem(`${DOCUMENT_STORAGE_PREFIX}${sessionId}`);
    if (storedDoc) {
      document = loadSavedDocument(storedDoc);
    }
  } catch {
    document = null;
  }

  if (focusedSubmachineId && (!document || !document.regions.some((r) => r.id === focusedSubmachineId))) {
    focusedSubmachineId = undefined;
  }

  let storedView: DiagramViewState | undefined;
  try {
    const rawView = storage.getItem(`${VIEW_STORAGE_PREFIX}${sessionId}:${viewId}`);
    if (rawView) {
      storedView = parseStoredView(JSON.parse(rawView), document) ?? undefined;
    }
  } catch {
    storedView = undefined;
  }

  const hasStoredView = storedView !== undefined;
  let view = storedView ?? document?.presentation?.views[viewId];
  if (view && focusedSubmachineId && view.focusedSubmachineId !== focusedSubmachineId) {
    view = { ...view, focusedSubmachineId };
  }

  return {
    sessionId,
    viewId,
    focusedSubmachineId,
    document,
    view: view ?? defaultView(focusedSubmachineId),
    hasStoredView,
  };
}

export function persistSharedDocument(
  storage: KeyValueStorage,
  sessionId: string,
  document: StateMachineDocument,
): void {
  storage.setItem(`${DOCUMENT_STORAGE_PREFIX}${sessionId}`, exportDocument(document));
}

export function persistWindowView(
  storage: KeyValueStorage,
  sessionId: string,
  viewId: string,
  view: DiagramViewState,
): void {
  storage.setItem(`${VIEW_STORAGE_PREFIX}${sessionId}:${viewId}`, JSON.stringify(view));
}

export function makeSubmachineWindowUrl(
  currentHref: string,
  sessionId: string,
  viewId: string,
  regionId: string,
): string {
  const url = new URL(currentHref);
  url.searchParams.set('smdDoc', sessionId);
  url.searchParams.set('smdView', viewId);
  url.searchParams.set('submachine', regionId);
  return url.toString();
}

export function documentForSave(
  document: StateMachineDocument,
  views: Record<string, DiagramViewState>,
  activeViewId?: string,
): StateMachineDocument {
  return {
    ...document,
    presentation: {
      version: 1,
      views: { ...(document.presentation?.views ?? {}), ...views },
      ...(activeViewId ? { activeViewId } : {}),
    },
  };
}
