// Photos the client flagged for editing. Kept on the client's device (localStorage), per share,
// by path inside the share (so the same name in two albums counts separately). Nothing is sent
// anywhere until the client presses "Send to Stef", which shares the file names as text.
import { CONFIG } from './config.js';

const key = (hash) => `flags:${hash}`;

function load(hash) {
  try {
    return new Set(JSON.parse(localStorage.getItem(key(hash)) || '[]'));
  } catch {
    return new Set();
  }
}

function save(hash, set) {
  if (set.size) localStorage.setItem(key(hash), JSON.stringify([...set]));
  else localStorage.removeItem(key(hash));
  window.dispatchEvent(new CustomEvent('flags:change', { detail: { hash } }));
}

export const isFlagged = (hash, path) => load(hash).has(path);

export function setFlagged(hash, paths, on) {
  const set = load(hash);
  for (const p of [].concat(paths)) {
    if (on) set.add(p);
    else set.delete(p);
  }
  save(hash, set);
}

export const toggleFlag = (hash, path) => {
  const on = !isFlagged(hash, path);
  setFlagged(hash, path, on);
  return on;
};

export const flagCount = (hash) => load(hash).size;

// "SHP04752, SHP04753": what Stef pastes into Lightroom's search bar. Sorted (shooting order),
// without duplicates, and without the extension unless config says otherwise (the export is
// .JPG, the original in Lightroom usually a raw file, so "SHP04752.JPG" might not match).
export function flagList(hash) {
  // A one-file share keeps its file at "/", which has no name; leave that out.
  const names = [...load(hash)].map((path) => path.split('/').filter(Boolean).pop()).filter(Boolean)
    .map((name) => (CONFIG.flagListWithExtension ? name : name.replace(/\.[^.]+$/, '')));
  return [...new Set(names)]
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
    .join(', ');
}
