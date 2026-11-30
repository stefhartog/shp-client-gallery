// Thin wrapper around FileBrowser's public share API. Endpoints and behaviour: docs/API.md.
import { CONFIG } from './config.js';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status; // 0 = network error
  }
}

// Same localStorage key FileBrowser uses, so a client who unlocked the share on FileBrowser's own
// page is not asked again here (and the other way round).
const passKey = (hash) => `sharepass:${hash}`;
export const getPassword = (hash) => localStorage.getItem(passKey(hash)) || '';
export const setPassword = (hash, pw) => localStorage.setItem(passKey(hash), pw);
export const clearPassword = (hash) => localStorage.removeItem(passKey(hash));

// Builds "/public/api/<endpoint>?a=1&b=2". Array values become repeated params (file=…&file=…).
function apiUrl(endpoint, params) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const v of [].concat(value)) query.append(key, v);
  }
  return `${CONFIG.apiBase}${endpoint}?${query}`;
}

async function getJson(endpoint, params, hash) {
  const pw = getPassword(hash);
  let res;
  try {
    res = await fetch(apiUrl(endpoint, params), {
      credentials: 'same-origin',
      // The header unlocks password shares. FileBrowser then also sets a cookie, which is what lets
      // plain <img> and <a href> URLs work (they can't send headers).
      headers: pw ? { 'X-SHARE-PASSWORD': encodeURIComponent(pw) } : {},
    });
  } catch {
    throw new ApiError(0, 'Network error');
  }
  let body = null;
  try { body = await res.json(); } catch { /* error pages may not be JSON */ }
  if (!res.ok) throw new ApiError(res.status, body?.message || res.statusText);
  return body;
}

export const getShareInfo = (hash) => getJson('/share/info', { hash }, hash);
export const getListing = (hash, path) => getJson('/resources', { hash, path }, hash);
// One file with its metadata (for videos: duration, codecs).
export const getFileInfo = (hash, path) => getJson('/resources', { hash, path, metadata: 'true' }, hash);

// Video playback. FileBrowser refuses inline video from /download and wants /media/stream, which
// needs the viewToken from the folder listing. Supports byte ranges, so video can seek and start
// before it has fully downloaded.
export const streamUrl = (hash, path, viewToken) =>
  apiUrl('/media/stream', { hash, file: path, viewToken });

export const previewUrl = (hash, path, size) =>
  apiUrl('/resources/preview', { hash, path, size, inline: 'true' });

export const downloadUrl = (hash, path) => apiUrl('/resources/download', { hash, file: path });

// paths: one folder ("/Album/") or a list of files. FileBrowser zips them all into one download.
export const zipUrl = (hash, paths) =>
  apiUrl('/resources/download', { hash, file: paths, algo: 'zip' });
