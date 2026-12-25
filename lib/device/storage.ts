import { downloadBytes, isOutdated, MODEL_CACHE, modelUrls, type CaptionModel } from './models';

/** Chrome stops saving when only about 4 GB of disk is left, whatever quota it reports. */
export const NOT_SAVED = "Couldn't save the models. The disk is probably almost full.";

/** Why the download won't fit, or null. Files that are already saved don't count against it. */
export async function storageProblem(needed: number, storage: StorageManager = navigator.storage) {
  const { quota = 0, usage = 0 } = await storage.estimate();
  if (quota >= needed) return null;
  const gb = (n: number) => (n / 1e9).toFixed(1);
  return `The models need ${gb(needed)} GB, but this browser allows ${gb(quota)} GB (${gb(usage)} GB used).`;
}

/** Frees the space of models we no longer use. */
async function deleteOutdatedModels() {
  if (!(await caches.has(MODEL_CACHE))) return;
  const cache = await caches.open(MODEL_CACHE);
  const old = (await cache.keys()).filter((request) => isOutdated(request.url));
  await Promise.all(old.map((request) => cache.delete(request)));
}

/** Makes room for the models, and throws when they won't fit. */
export async function prepareStorage(captions: CaptionModel) {
  await deleteOutdatedModels();
  const problem = await storageProblem(downloadBytes(captions));
  if (problem) throw new Error(problem);
  await navigator.storage.persist();
}

/** Whether every model file is in this browser, so loading needs no download. */
export async function areModelsSaved(captions: CaptionModel): Promise<boolean> {
  if (typeof caches === 'undefined' || !(await caches.has(MODEL_CACHE))) return false;
  const cache = await caches.open(MODEL_CACHE);
  const found = await Promise.all(modelUrls(captions).map((url) => cache.match(url)));
  return found.every(Boolean);
}

export const deleteModels = () => caches.delete(MODEL_CACHE);
