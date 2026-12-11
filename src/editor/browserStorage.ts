import { exportDocument, loadSavedDocument } from '../model/serialization';
import type { StateMachineDocument } from '../types/graph';

export const SMD_STORAGE_PREFIX = 'smd:layout:';

export interface SavedStateMachineEntry {
  name: string;
  savedAt: string;
}

function getStorage(storage?: Storage): Storage | null {
  if (storage) return storage;
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function sanitizeDiagramName(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9_\u4e00-\u9fff-]/g, '-').slice(0, 64);
  return cleaned || 'state-machine';
}

export function saveStateMachineLayout(
  name: string,
  doc: StateMachineDocument,
  storage?: Storage,
): SavedStateMachineEntry {
  const store = getStorage(storage);
  if (!store) throw new Error('Browser storage is unavailable.');
  const safeName = sanitizeDiagramName(name);
  const savedAt = new Date().toISOString();
  const payloadDoc: StateMachineDocument = {
    ...doc,
    meta: {
      ...doc.meta,
      name: safeName,
      savedAt,
    },
  };
  store.setItem(`${SMD_STORAGE_PREFIX}${safeName}`, exportDocument(payloadDoc));
  return { name: safeName, savedAt };
}

export function loadStateMachineLayout(name: string, storage?: Storage): StateMachineDocument | null {
  const store = getStorage(storage);
  if (!store) return null;
  const raw = store.getItem(`${SMD_STORAGE_PREFIX}${name}`);
  if (!raw) return null;
  return loadSavedDocument(raw);
}

export function listSavedStateMachines(storage?: Storage): SavedStateMachineEntry[] {
  const store = getStorage(storage);
  if (!store) return [];
  const items: SavedStateMachineEntry[] = [];
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (!key || !key.startsWith(SMD_STORAGE_PREFIX)) continue;
    const name = key.slice(SMD_STORAGE_PREFIX.length);
    let savedAt = '';
    try {
      const parsed = JSON.parse(store.getItem(key) ?? '{}') as { meta?: { savedAt?: string } };
      savedAt = typeof parsed.meta?.savedAt === 'string' ? parsed.meta.savedAt : '';
    } catch {
      // ignore malformed entry metadata
    }
    items.push({ name, savedAt });
  }
  items.sort((a, b) => b.savedAt.localeCompare(a.savedAt) || a.name.localeCompare(b.name));
  return items;
}

export function deleteSavedStateMachine(name: string, storage?: Storage): void {
  const store = getStorage(storage);
  if (!store) return;
  store.removeItem(`${SMD_STORAGE_PREFIX}${name}`);
}
