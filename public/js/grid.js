// Justified photo grid: rows of equal height that fill the width, every photo uncropped, read left
// to right in shooting order (like Google Photos or Flickr).
//
// A row can only be laid out once the shape of each photo in it is known, and FileBrowser's
// listing has no sizes. So previews load in order, a few at a time, and rows are placed from the
// top down as soon as they are complete. Placed rows never move (until the window is resized).
// Below them a placeholder shows that more is coming; scrolling near it loads the next batch.
//
// Server warm-up: once the first screenfuls are in, the rest of the folder's grid previews are
// requested with HEAD. FileBrowser then generates and caches them (its first request for a
// preview is the slow one), but sends no image, so it costs the client almost no data. When the
// client scrolls down, the real requests come straight from FileBrowser's cache.

// Space between photos: the --gap set in gallery.css, so albums and photos are spaced alike.
const GAP = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--gap')) || 4;
const TARGET_ROW_HEIGHT = () => (window.innerWidth < 600 ? 170 : 240);
const PARALLEL_LOADS = 6;
const BATCH = 24;               // how many more previews to fetch each time the end comes near
const FALLBACK_RATIO = 2 / 3;   // used if a preview fails to load
const PARALLEL_WARMUPS = 2;     // gentle on the server; these run in the background

// Touch: hold a tile to select it, then drag to select a range (see "Hold and drag" below).
const HOLD_MS = 450;
const MOVE_TOLERANCE = 10;  // px a finger may drift during the hold before it counts as a scroll
const DRAG_START = 24;      // px after the hold before it counts as a drag (a wobble isn't one)
const EDGE = 70;            // px from the top or bottom of the screen where dragging auto-scrolls

function formatDuration(seconds) {
  const total = Math.round(seconds); // round first, so 59.6 s reads 1:00, not 0:60
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * items: [{ name, gridSrc, kind: 'photo'|'video', flagged?, width?, height?, duration? }]
 *        width/height are filled in here once the preview has loaded (the lightbox uses them).
 * handlers.onClick(index, event)   a normal tap / click (event.shiftKey: range on a computer)
 * The rest is optional (a portfolio only has clicks):
 * handlers.onMenu(index, x, y)     right-click (computers)
 * handlers.onHoldStart(index)      touch: a tile was held down
 * handlers.onDragTo(index)         touch: after a hold, the finger is now over this tile
 * handlers.onHoldEnd(x, y)         touch: the finger lifted after a hold (with or without a drag)
 * handlers.onHoldCancel()          touch: the browser took the gesture over (e.g. a scroll)
 * fill: for a few photos on their own: every row fills the width, also the last one.
 */
export function createGrid(items, handlers, { fill = false } = {}) {
  const grid = document.createElement('div');
  grid.className = 'grid';
  const rowsEl = document.createElement('div');
  rowsEl.className = 'grid-rows';
  const more = document.createElement('div');
  more.className = 'grid-more';
  more.innerHTML = '<div class="skeleton"></div><div class="skeleton"></div>';
  grid.append(rowsEl, more);

  const ratios = new Array(items.length).fill(null); // width / height, once known
  let placed = 0;    // items [0, placed) are in rows
  let wanted = BATCH; // previews we are allowed to start loading
  let next = 0;      // next preview to start loading
  let active = 0;    // previews loading right now
  let width = 0;     // grid width the current rows were laid out for

  // ---- Tiles (created up front; attached to a row when it is placed) -------------------

  const tiles = items.map((item, index) => {
    const tile = document.createElement('a');
    tile.className = item.kind === 'video' ? 'tile video' : 'tile';
    tile.dataset.index = index;
    tile.href = item.gridSrc; // a real link for keyboard users; the click is intercepted
    tile.draggable = false; // or an iPhone picks the link up halfway through a hold and drag
    tile.setAttribute('aria-label', `${item.kind === 'video' ? 'Video' : 'Photo'} ${index + 1}: ${item.name}`);

    const img = new Image();
    img.alt = '';
    img.draggable = false;
    img.decoding = 'async';
    tile.append(img);

    if (item.kind === 'video') {
      const badge = document.createElement('span');
      badge.className = 'video-badge';
      badge.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg><span class="duration"></span>';
      tile.append(badge);
    }

    const check = document.createElement('span');
    check.className = 'check';
    check.setAttribute('aria-hidden', 'true');

    // Shown when the client has flagged this item for editing (see flags.js).
    const flag = document.createElement('span');
    flag.className = 'flag-badge';
    flag.setAttribute('aria-hidden', 'true');
    flag.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M5 21V4m0 0h11l-2 4 2 4H5z"/></svg>';

    tile.append(check, flag);
    if (item.flagged) tile.classList.add('flagged');

    tile.addEventListener('click', (e) => {
      e.preventDefault();
      if (suppressClick) { // the finger lifting after a hold is not a tap
        suppressClick = false;
        return;
      }
      handlers.onClick(index, e);
    });
    tile.addEventListener('contextmenu', (e) => {
      e.preventDefault(); // also Android's own long-press menu: our hold handles touch
      if (lastPointer !== 'touch') handlers.onMenu?.(index, e.clientX, e.clientY);
    });
    return tile;
  });

  // ---- Hold and drag (touch) ------------------------------------------------------------
  // Hold a tile: it's selected (selection.js). Lift the finger: a menu for the selection. Or,
  // after the hold, drag: everything between the first tile and the one under the finger gets
  // selected, and near the screen's top or bottom edge the page scrolls along. A normal swipe
  // still scrolls: only once the hold has fired do we stop the browser from scrolling.

  let press = null;       // { index, x, y, lastX, lastY, timer, held, dragging }
  let suppressClick = false;
  let lastPointer = 'mouse';
  let scrollFrame = null;

  function endPress() {
    if (press) clearTimeout(press.timer);
    press = null;
    cancelAnimationFrame(scrollFrame);
    scrollFrame = null;
  }

  function dragTo() {
    const el = document.elementFromPoint(press.lastX, press.lastY)?.closest('.tile');
    if (el && rowsEl.contains(el)) handlers.onDragTo(Number(el.dataset.index));
  }

  function autoScroll() {
    if (scrollFrame) return;
    const step = () => {
      scrollFrame = null;
      if (!press?.dragging) return;
      const y = press.lastY;
      const bottom = window.innerHeight - EDGE;
      const speed = y < EDGE ? -(EDGE - y) / 3 : y > bottom ? (y - bottom) / 3 : 0;
      if (!speed) return;
      window.scrollBy(0, speed);
      dragTo(); // new tiles slide under the finger
      scrollFrame = requestAnimationFrame(step);
    };
    scrollFrame = requestAnimationFrame(step);
  }

  rowsEl.addEventListener('pointerdown', (e) => {
    lastPointer = e.pointerType;
    suppressClick = false;
    if (e.pointerType !== 'touch' || !e.isPrimary || !handlers.onHoldStart) return;
    const tile = e.target.closest('.tile');
    if (!tile) return;
    endPress();
    const index = Number(tile.dataset.index);
    const p = { index, x: e.clientX, y: e.clientY, lastX: e.clientX, lastY: e.clientY, held: false, dragging: false };
    p.timer = setTimeout(() => {
      p.held = true;
      suppressClick = true;
      navigator.vibrate?.(10);
      handlers.onHoldStart(index);
    }, HOLD_MS);
    press = p;
  });
  rowsEl.addEventListener('pointermove', (e) => {
    if (!press || e.pointerType !== 'touch') return;
    press.lastX = e.clientX;
    press.lastY = e.clientY;
    const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y);
    if (!press.held) {
      if (moved > MOVE_TOLERANCE) endPress(); // a scroll or swipe, not a hold
      return;
    }
    if (!press.dragging && moved > DRAG_START) press.dragging = true;
    if (press.dragging) {
      dragTo();
      autoScroll();
    }
  });
  // After the hold the finger belongs to us: no scrolling (needs a non-passive listener).
  rowsEl.addEventListener('touchmove', (e) => {
    if (press?.held && e.cancelable) e.preventDefault();
  }, { passive: false });
  rowsEl.addEventListener('pointerup', (e) => {
    if (!press || e.pointerType !== 'touch') return;
    const { held } = press;
    endPress();
    if (held) handlers.onHoldEnd(e.clientX, e.clientY);
  });
  rowsEl.addEventListener('pointercancel', () => {
    if (!press) return;
    const { held } = press;
    endPress();
    if (held) handlers.onHoldCancel();
  });

  // ---- Loading previews in order --------------------------------------------------------

  function pump() {
    if (next >= wanted && active === 0 && moreIsNear()) wanted = next + BATCH;
    while (active < PARALLEL_LOADS && next < items.length && next < wanted) {
      const index = next++;
      const item = items[index];
      const img = tiles[index].querySelector('img');
      active++;
      const done = (ok) => {
        active--;
        if (ok) {
          item.width = img.naturalWidth;
          item.height = img.naturalHeight;
          ratios[index] = img.naturalWidth / img.naturalHeight;
          img.classList.add('loaded');
        } else {
          ratios[index] = FALLBACK_RATIO;
          tiles[index].classList.add('broken');
        }
        placeRows();
        pump();
      };
      img.onload = () => done(true);
      img.onerror = () => {
        // An R2 preview that fails: try FileBrowser's once before giving up.
        if (item.gridFallback && img.src !== new URL(item.gridFallback, location.href).href) {
          img.src = item.gridFallback;
          return;
        }
        done(false);
      };
      if (index < 8) img.fetchPriority = 'high';
      img.src = item.gridSrc;
    }
    // The visible part is done: use the quiet time to warm the server cache for the rest.
    if (active === 0 && next >= wanted) startWarmup();
  }

  // ---- Server warm-up (see the top of this file) ----------------------------------------

  let warmNext = 0;
  let warming = 0;
  let stopped = false;

  function startWarmup() {
    while (!stopped && warming < PARALLEL_WARMUPS) {
      // Skip what the grid has already requested for real.
      warmNext = Math.max(warmNext, next);
      // Previews on R2 need no warming: FileBrowser doesn't have to make them.
      while (warmNext < items.length && /^https?:/.test(items[warmNext].gridSrc)) warmNext++;
      if (warmNext >= items.length) return;
      const index = warmNext++;
      warming++;
      fetch(items[index].gridSrc, { method: 'HEAD', credentials: 'same-origin', cache: 'no-store' })
        .catch(() => {}) // a failed warm-up is harmless: the real request will just be slower
        .finally(() => {
          warming--;
          startWarmup();
        });
    }
  }

  // ---- Row layout -----------------------------------------------------------------------

  function makeRow(start, end, height) {
    const row = document.createElement('div');
    row.className = 'grid-row';
    row.style.height = `${height}px`;
    row.style.gap = `${GAP()}px`;
    for (let i = start; i < end; i++) {
      tiles[i].style.width = `${(ratios[i] * height).toFixed(2)}px`;
      row.append(tiles[i]);
    }
    return row;
  }

  // For `fill`: the rows, as [start, end, height], that together come closest to the target height.
  function fullRows(start, avail, target) {
    if (start >= items.length) return { cost: 0, rows: [] };
    let best = null;
    let sum = 0;
    for (let end = start + 1; end <= items.length; end++) {
      sum += ratios[end - 1];
      const height = (avail - GAP() * (end - start - 1)) / sum;
      const rest = fullRows(end, avail, target);
      const cost = Math.log(height / target) ** 2 + rest.cost;
      if (!best || cost < best.cost) best = { cost, rows: [[start, end, height], ...rest.rows] };
      if (height < target / 2) break; // more photos only make it lower
    }
    return best;
  }

  // Places as many complete rows as the known ratios allow, starting at `placed`.
  function placeRows() {
    const gap = GAP();
    const target = TARGET_ROW_HEIGHT();
    const avail = rowsEl.clientWidth || grid.clientWidth;
    if (!avail) return;
    width = avail;

    if (fill && placed < items.length) {
      if (ratios.includes(null)) return; // which rows are best depends on all of them
      rowsEl.append(...fullRows(0, avail, target).rows.map((row) => makeRow(...row)));
      placed = items.length;
    }

    let start = placed;
    let sum = 0;
    let prevHeight = Infinity; // row height without the item being added
    for (let i = placed; i < items.length; i++) {
      if (ratios[i] === null) break; // wait for this preview
      sum += ratios[i];
      const count = i - start + 1;
      const height = (avail - gap * (count - 1)) / sum;
      if (height <= target) {
        // Adding this item pushed the row below the target height. End the row either with it
        // or just before it, whichever lands closer to the target.
        const endBefore = count > 1 && prevHeight - target < target - height;
        const end = endBefore ? i : i + 1;
        rowsEl.append(makeRow(start, end, endBefore ? prevHeight : height));
        placed = end;
        start = placed;
        sum = 0;
        prevHeight = Infinity;
        if (endBefore) i--; // this item starts the next row
        continue;
      }
      prevHeight = height;
    }
    // Last, unfinished row: once everything is known, show it at normal height, not stretched.
    if (placed < items.length && start < items.length && ratios.slice(start).every((r) => r !== null)) {
      rowsEl.append(makeRow(start, items.length, target));
      placed = items.length;
    }
    if (placed >= items.length) {
      more.remove();
      observer.disconnect();
      window.removeEventListener('scroll', onScroll);
    }
  }

  // Lay everything out again for a new width (rotation, window resize).
  function relayout() {
    const avail = rowsEl.clientWidth || grid.clientWidth;
    if (!avail || Math.abs(avail - width) < 1) return;
    rowsEl.replaceChildren();
    placed = 0;
    placeRows();
  }

  // Load the next batch while the placeholder at the bottom is within ~1.5 screens below the
  // viewport. The observer wakes us up when scrolling brings it near; pump() then measures its
  // position itself, because after a batch the rows have grown and the observer's answer is stale.
  const moreIsNear = () =>
    more.isConnected && more.getBoundingClientRect().top < window.innerHeight * 2.5;
  const observer = new IntersectionObserver((entries) => {
    if (entries.at(-1).isIntersecting) pump();
  }, { rootMargin: '150% 0px' });

  // The observer only reports when the placeholder enters or leaves that zone. With cached
  // previews a batch finishes in a flash: new rows push the placeholder away ("not near, stop"),
  // and if the client is already scrolling down it is back in the zone before the browser looks
  // again, so no new report ever comes and loading stalls with the placeholder in view. So also
  // check while scrolling (at most once per frame; pump() itself decides if anything is needed).
  let scrollCheckQueued = false;
  const onScroll = () => {
    if (scrollCheckQueued) return;
    scrollCheckQueued = true;
    requestAnimationFrame(() => {
      scrollCheckQueued = false;
      pump();
    });
  };
  window.addEventListener('scroll', onScroll, { passive: true });

  const resizeObserver = new ResizeObserver(() => relayout());

  // Start once the grid is in the page, so its width is known.
  requestAnimationFrame(() => {
    observer.observe(more);
    resizeObserver.observe(rowsEl);
    pump();
  });

  // ---- Interface used by the folder view, lightbox and selection ------------------------

  grid.destroy = () => {
    stopped = true; // stop warming up when the client leaves this folder
    observer.disconnect();
    resizeObserver.disconnect();
    window.removeEventListener('scroll', onScroll);
  };
  // Scroll the grid to an item (when the lightbox closes on another one). If the lightbox went
  // past what is laid out, make sure those previews load.
  grid.revealPhoto = (index) => {
    if (index >= placed) {
      wanted = Math.max(wanted, index + BATCH);
      pump();
      more.scrollIntoView({ block: 'end' });
    } else {
      tiles[index].scrollIntoView({ block: 'nearest' });
    }
  };
  grid.thumbnailFor = (index) => (index < placed ? tiles[index].querySelector('img') : undefined);
  grid.setDuration = (index, seconds) => {
    const el = tiles[index]?.querySelector('.duration');
    if (el && seconds) el.textContent = formatDuration(seconds);
  };
  grid.setFlagged = (index, on) => tiles[index]?.classList.toggle('flagged', on);
  grid.setSelected = (index, on) => {
    tiles[index]?.classList.toggle('selected', on);
    tiles[index]?.setAttribute('aria-pressed', on ? 'true' : 'false');
  };
  grid.setSelecting = (on) => {
    grid.classList.toggle('selecting', on);
    if (!on) tiles.forEach((t) => t.removeAttribute('aria-pressed'));
  };

  return grid;
}

/**
 * The photos in two grids, for a page with text in between: the first `count`, and the rest. Together
 * they work as one for the lightbox (index = place among all photos). Returns { first, rest, both }.
 */
export function createSplitGrid(items, count, { onClick }) {
  const first = createGrid(items.slice(0, count), { onClick }, { fill: true });
  const rest = createGrid(items.slice(count), { onClick: (index, event) => onClick(index + count, event) });
  const at = (index) => (index < count ? [first, index] : [rest, index - count]);
  return {
    first, rest,
    both: {
      destroy() { first.destroy(); rest.destroy(); },
      revealPhoto(index) { const [grid, i] = at(index); grid.revealPhoto(i); },
      thumbnailFor(index) { const [grid, i] = at(index); return grid.thumbnailFor(i); },
    },
  };
}
