// Minimal cross-browser adapter for Chrome/Edge (chrome.*) and Firefox (browser.*).

export const ext = typeof globalThis.browser !== 'undefined' && globalThis.browser?.runtime?.id
  ? globalThis.browser
  : globalThis.chrome;

export const isFirefox = Boolean(
  typeof globalThis.browser !== 'undefined'
  && globalThis.browser?.proxy?.onRequest
);

export function callApi(fn, ...args) {
  if (isFirefox) {
    return fn(...args);
  }
  return new Promise((resolve, reject) => {
    try {
      const maybePromise = fn(...args, (result) => {
        const err = globalThis.chrome?.runtime?.lastError;
        if (err) reject(new Error(err.message || String(err)));
        else resolve(result);
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(resolve, reject);
      }
    } catch (err) {
      reject(err);
    }
  });
}

export async function storageGet(keys) {
  return await callApi(ext.storage.local.get.bind(ext.storage.local), keys);
}

export async function storageSet(items) {
  return await callApi(ext.storage.local.set.bind(ext.storage.local), items);
}

export async function sendRuntimeMessage(message) {
  return await callApi(ext.runtime.sendMessage.bind(ext.runtime), message);
}

export async function getActiveTabUrl() {
  try {
    const tabs = await callApi(ext.tabs.query.bind(ext.tabs), { active: true, currentWindow: true });
    const url = tabs?.[0]?.url || '';
    return /^https?:\/\//i.test(url) ? url : '';
  } catch {
    return '';
  }
}

export async function openExternalTab(url) {
  try {
    await callApi(ext.tabs.create.bind(ext.tabs), { url });
  } catch {
    // Fallback if tabs permission is restricted
    if (typeof window !== 'undefined') window.open(url, '_blank', 'noopener,noreferrer');
  }
}
