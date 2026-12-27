/**
 * @module offline-store
 * Native and IndexedDB persistence adapter for offline transactions and queueing.
 *
 * Zero UI or network dependencies — acts as a clean storage adapter at the seam.
 */

import { isNativeApp, nativeOfflineAdd, nativeOfflineList, nativeOfflineDelete } from './native-bridge';
import { OFFLINE_DB_NAME, OFFLINE_DB_VERSION, OFFLINE_STORE_NAME } from './config';

/** Open (or create) the IndexedDB instance for offline queueing. */
export const openOfflineDB = (): Promise<IDBDatabase> => {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      return reject(new Error('IndexedDB is not supported in this environment.'));
    }
    const request = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(OFFLINE_STORE_NAME)) {
        db.createObjectStore(OFFLINE_STORE_NAME, { keyPath: 'id', autoIncrement: true });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
};

/** Add a payload item to the offline IndexedDB store. */
export const addOfflineItem = async (item: object): Promise<IDBValidKey> => {
  if (isNativeApp()) return nativeOfflineAdd(item);
  const db = await openOfflineDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OFFLINE_STORE_NAME, 'readwrite');
    const store = tx.objectStore(OFFLINE_STORE_NAME);
    const request = store.add(item);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
};

export interface OfflineItem {
  id: number;
  queuedAt: string;
  initiatorScope?: string;
  status?: 'pending' | 'rejected';
  lastError?: string;
  payload: {
    action: string;
    groupId?: string;
    operationId?: string;
    queuedAt?: unknown;
    nama?: string;
    month?: string;
    dataForm?: {
      nominal?: number | string;
      keterangan?: string;
      bulanIuran?: string;
      tahunIuran?: number | string;
    };
    [key: string]: unknown;
  };
}

const NATIVE_META_KEY = 'finkas_native_queue_meta';
type NativeItemMeta = { status?: 'pending' | 'rejected'; lastError?: string };

/** Durable quarantine metadata overlay for native bridge items whose IPC
 * layer does not yet expose an update command. */
let nativeItemMeta: Map<number, NativeItemMeta> | null = null;

const getNativeItemMeta = (): Map<number, NativeItemMeta> => {
  if (nativeItemMeta) return nativeItemMeta;
  const map = new Map<number, NativeItemMeta>();
  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      const raw = localStorage.getItem(NATIVE_META_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const key of Object.keys(parsed)) {
            if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
            const id = Number(key);
            if (!Number.isInteger(id) || id < 0) continue;
            const entry = (parsed as Record<string, unknown>)[key];
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
            const rec = entry as Record<string, unknown>;
            const status = rec.status === 'pending' || rec.status === 'rejected' ? rec.status : undefined;
            const lastError = typeof rec.lastError === 'string' ? rec.lastError : undefined;
            map.set(id, { status, lastError });
          }
        }
      }
    }
  } catch {
    // Ignore storage/parse failures in restricted environments.
  }
  nativeItemMeta = map;
  return map;
};

const saveNativeItemMeta = (map: Map<number, NativeItemMeta>): void => {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return;
    if (map.size === 0) {
      localStorage.removeItem(NATIVE_META_KEY);
      return;
    }
    const obj: Record<string, NativeItemMeta> = Object.create(null);
    for (const [id, meta] of map) {
      obj[String(id)] = meta;
    }
    localStorage.setItem(NATIVE_META_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage quota/access failures in restricted environments.
  }
};

/** Retrieve all queued items from the offline store. */
export const getOfflineItems = async (): Promise<OfflineItem[]> => {
  if (isNativeApp()) {
    const items = await nativeOfflineList();
    const metaMap = getNativeItemMeta();
    const liveIds = new Set(items.map((item) => item.id));
    let pruned = false;
    for (const id of [...metaMap.keys()]) {
      if (!liveIds.has(id)) {
        metaMap.delete(id);
        pruned = true;
      }
    }
    if (pruned) saveNativeItemMeta(metaMap);
    return items.map((item) => {
      const meta = metaMap.get(item.id);
      return meta ? { ...item, ...meta } : item;
    });
  }
  const db = await openOfflineDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OFFLINE_STORE_NAME, 'readonly');
    const store = tx.objectStore(OFFLINE_STORE_NAME);
    const request = store.getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
};

/** Update an existing queued item in the offline store (e.g. quarantine status). */
export const updateOfflineItem = async (item: OfflineItem): Promise<void> => {
  if (isNativeApp()) {
    const metaMap = getNativeItemMeta();
    metaMap.set(item.id, { status: item.status, lastError: item.lastError });
    saveNativeItemMeta(metaMap);
    return;
  }
  const db = await openOfflineDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OFFLINE_STORE_NAME, 'readwrite');
    const store = tx.objectStore(OFFLINE_STORE_NAME);
    const request = store.put(item);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
};

/** Delete a single queued item from the offline store by its key. */
export const deleteOfflineItem = async (id: number): Promise<void> => {
  if (isNativeApp()) {
    const metaMap = getNativeItemMeta();
    if (metaMap.delete(id)) saveNativeItemMeta(metaMap);
    return nativeOfflineDelete(id);
  }
  const db = await openOfflineDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OFFLINE_STORE_NAME, 'readwrite');
    const store = tx.objectStore(OFFLINE_STORE_NAME);
    const request = store.delete(id);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
};
