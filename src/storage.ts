import type { StudioConfig } from './types';
export interface StoredAsset {
  id: string;
  name: string;
  type: 'image' | 'video';
  blob: Blob;
  width: number;
  height: number;
}
export interface Project {
  name: string;
  config: StudioConfig;
  assets: StoredAsset[];
  primary: string | null;
  secondary: string | null;
  cover?: string | null;
}
const DB = 'forma-studio';
async function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('projects');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// WebKit can allow IndexedDB yet refuse to clone a Blob (notably in a
// private window). Only use byte records after an actual media write fails.
type EncodedMedia = { bytes: ArrayBuffer; mime: string };
type Media = { blob: Blob };
type StoredProject = { assets: Media[]; soundtrack?: Media };
const writes = new Map<string, Promise<void>>();
let needsBytes = false;
async function encodeMedia(item: Media) {
  return { ...item, blob: { bytes: await item.blob.arrayBuffer(), mime: item.blob.type } };
}
function restoreMedia(item: Media) {
  const raw: unknown = item.blob;
  if (raw instanceof Blob) return;
  const encoded = raw as Partial<EncodedMedia> | undefined;
  if (!(encoded?.bytes instanceof ArrayBuffer) || typeof encoded.mime !== 'string')
    throw new Error('Unreadable project media.');
  item.blob = new Blob([encoded.bytes], { type: encoded.mime });
}
export function restoreMediaBlobs(record: unknown) {
  if (!record || typeof record !== 'object') return;
  const data = record as StoredProject;
  if (Array.isArray(data.assets)) data.assets.forEach(restoreMedia);
  if (data.soundtrack) restoreMedia(data.soundtrack);
}
function putProject(db: IDBDatabase, value: unknown) {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('projects', 'readwrite');
    const request = tx.objectStore('projects').put(value, 'current');
    let cause: DOMException | null = null;
    request.onerror = () => {
      cause = request.error;
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () =>
      reject(cause ?? tx.error ?? new DOMException('Saving interrupted.', 'AbortError'));
  });
}
export function writeProject<T extends StoredProject>(db: IDBDatabase, record: T) {
  // Keep asynchronous conversions in edit order for each database.
  const pending = writes.get(db.name) ?? Promise.resolve();
  const task = pending
    .catch(() => {})
    .then(async () => {
      if (!record.assets.length && !record.soundtrack) return putProject(db, record);
      if (!needsBytes) {
        try {
          return await putProject(db, record);
        } catch (error) {
          if (
            !(error instanceof DOMException) ||
            !['UnknownError', 'DataCloneError', 'DataError'].includes(error.name)
          )
            throw error;
        }
      }
      const assets = [];
      for (const asset of record.assets) assets.push(await encodeMedia(asset));
      const encoded = {
        ...record,
        assets,
        ...(record.soundtrack ? { soundtrack: await encodeMedia(record.soundtrack) } : {}),
      };
      await putProject(db, encoded);
      needsBytes = true;
    });
  writes.set(db.name, task);
  return task.finally(() => {
    if (writes.get(db.name) === task) writes.delete(db.name);
  });
}
export async function saveLocal(project: Project) {
  const db = await database();
  try {
    await writeProject(db, project);
  } finally {
    db.close();
  }
}
export async function loadLocal(): Promise<Project | null> {
  const db = await database();
  try {
    const value = await new Promise<Project | null>((resolve, reject) => {
      const tx = db.transaction('projects', 'readonly');
      const req = tx.objectStore('projects').get('current');
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
      tx.onabort = () =>
        reject(tx.error ?? new DOMException('Reading this project was interrupted.', 'AbortError'));
    });
    restoreMediaBlobs(value);
    return value;
  } finally {
    db.close();
  }
}
export async function blobToData(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}
