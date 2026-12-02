// Full-screen viewer, built on PhotoSwipe 5 (public/vendor/photoswipe).
import PhotoSwipe from '../vendor/photoswipe/photoswipe.esm.min.js';
import { CONFIG } from './config.js';
import { icons } from './dom.js';
import { watchMenuGesture } from './gestures.js';
import { openMenu, closeMenu } from './menu.js';
import { saveFiles } from './savefiles.js';
import { isFlagged, toggleFlag } from './flags.js';
import { isTouchDevice } from './device.js';

const LIGHTBOX_WIDTH = 1200; // px, buttons and arrows included, on big screens (also in gallery.css)
const ARROW = 80;            // px beside the photo for an arrow

// Right-click / long-press on the photo or video: a menu to flag it or download the original.
// It also replaces the browser's own "Save image" menu.
function setUpMenu(pswp, photos, hash, canDownload, extraItems) {
  const onMedia = (target) => !!target.closest?.('.pswp__img, .pswp__video video');
  const press = watchMenuGesture(pswp.element, (x, y) => {
    const photo = photos[pswp.currIndex];
    const flagged = isFlagged(hash, photo.path);
    openMenu({
      title: photo.name,
      x,
      y,
      items: [
        { label: flagged ? 'Unflag' : 'Flag for editing', icon: flagged ? icons.flagFilled : icons.flag, action: () => toggleFlag(hash, photo.path) },
        canDownload && { label: 'Download original', icon: icons.download, action: () => saveFiles([photo]) },
        ...(extraItems ? extraItems(photo, x, y) : []),
      ].filter(Boolean),
    });
  }, onMedia);

  // Lifting the finger after a long-press would otherwise count as a tap and toggle the controls.
  pswp.element.addEventListener('pointerup', (e) => {
    if (press.wasLongPress()) e.stopPropagation();
  }, true);

  pswp.on('change', closeMenu);
  pswp.on('close', closeMenu);
}

// After a swipe the photo glides into place for a moment. A tap on a button during that glide
// makes PhotoSwipe stop the glide a few pixels short; it then treats the strip as still being
// swiped and cancels the button's click, so e.g. Download does nothing until the next tap.
// Finish the glide instantly when a button is touched, before PhotoSwipe sees the touch
// (capture phase), so the tap always counts.
function settleBeforeButtonTaps(pswp) {
  pswp.element.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.pswp__button') && pswp.mainScroll.isShifted()) {
      pswp.mainScroll.moveIndexBy(0, false);
    }
  }, true);
}

// On touch screens the lightbox buttons act when the finger lifts, not on the "click" that the
// browser makes from the tap afterwards. For a few seconds after a swipe, phones can hold back or
// drop that click (the first tap then seems to do nothing). The finger-up itself always arrives.
// The click that may still follow is swallowed, so nothing happens twice. Mouse use is unchanged.
let lastTouchAction = 0;
document.addEventListener('click', (e) => {
  // Only real clicks: startDownload() makes its own (untrusted) click, which must go through.
  if (e.isTrusted && Date.now() - lastTouchAction < 700) {
    e.preventDefault();
    e.stopPropagation();
  }
}, true);

function actOnTouchRelease(pswp, actions) {
  let down = null;
  pswp.element.addEventListener('pointerdown', (e) => {
    const button = e.pointerType !== 'mouse' && e.target.closest('.pswp__button');
    down = button ? { button, id: e.pointerId, x: e.clientX, y: e.clientY } : null;
  }, true);
  pswp.element.addEventListener('pointerup', (e) => {
    if (!down || e.pointerId !== down.id) return;
    const { button, x, y } = down;
    down = null;
    if (Math.hypot(e.clientX - x, e.clientY - y) > 15) return; // a drag that started on a button
    const selector = Object.keys(actions).find((s) => button.matches(s));
    if (!selector) return;
    actions[selector]();
    lastTouchAction = Date.now();
  }, true);
  pswp.element.addEventListener('pointercancel', () => { down = null; }, true);
}

// PhotoSwipe needs each image's size before it loads. The grid has usually measured it already;
// if not we guess 2:3 portrait, and correct it once the large preview arrives.
function displaySize(photo) {
  // Videos are real full-size video, so let them fill the screen; photos stop at the preview size.
  const longEdge = photo.kind === 'video' ? 1920 : (photo.lightboxEdge || CONFIG.lightboxLongEdge);
  if (!photo.width) return { width: Math.round(longEdge * 2 / 3), height: longEdge };
  const scale = longEdge / Math.max(photo.width, photo.height);
  return { width: Math.round(photo.width * scale), height: Math.round(photo.height * scale) };
}

// Videos are custom PhotoSwipe slides holding a <video> element. Neighbouring slides are built in
// advance, so videos only start loading once they become the current slide (saves mobile data).
function setUpVideo(pswp) {
  const videoOf = (content) => content.element?.querySelector?.('video');

  pswp.on('contentLoad', (e) => {
    const { content } = e;
    if (content.data.type !== 'video') return;
    e.preventDefault();
    const photo = content.data.photo;

    const video = document.createElement('video');
    video.controls = true;
    video.playsInline = true;            // iPhone: play inside the page, not full-screen
    video.preload = 'none';
    video.poster = photo.lightboxSrc;    // FileBrowser's still from the video
    video.setAttribute('controlslist', 'nodownload'); // our own download button gives the original
    video.disablePictureInPicture = true;
    video.src = photo.streamSrc;

    // Let the video's own controls bar take touches: without this, dragging the progress bar
    // would swipe to the next slide.
    video.addEventListener('pointerdown', (ev) => {
      const rect = video.getBoundingClientRect();
      if (ev.clientY > rect.bottom - 70) ev.stopPropagation();
    });

    const wrap = document.createElement('div');
    wrap.className = 'pswp__content pswp__video';
    wrap.append(video);
    content.element = wrap;

    // Shape unknown (grid hadn't loaded the still yet): read it from the poster and resize.
    if (!photo.width) {
      const probe = new Image();
      probe.onload = () => {
        photo.width = probe.naturalWidth;
        photo.height = probe.naturalHeight;
        pswp.refreshSlideContent(content.index);
      };
      probe.src = photo.gridSrc;
    }
  });

  pswp.on('contentActivate', ({ content }) => {
    const video = videoOf(content);
    if (!video) return;
    video.preload = 'auto';
    // Start playing straight away. Browsers may refuse (e.g. after a swipe rather than a tap);
    // then the client just presses play.
    video.play().catch(() => {});
  });

  pswp.on('contentDeactivate', ({ content }) => videoOf(content)?.pause());

  // Stop downloading when a slide is thrown away.
  pswp.on('contentDestroy', ({ content }) => {
    const video = videoOf(content);
    if (!video) return;
    video.pause();
    video.removeAttribute('src');
    video.load();
  });
}

/**
 * photos: [{ kind, name, gridSrc, lightboxSrc, streamSrc?, downloadHref, width?, height? }]
 * grid: the element from createGrid (for the open/close zoom animation)
 * viewOnly: a portfolio: just look and swipe. No flag, download, menu or file name.
 */
export function openLightbox({ photos, index, grid, hash, canDownload, extraItems = null, viewOnly = false }) {
  const pswp = new PhotoSwipe({
    dataSource: photos,
    index,
    preload: [1, 1], // the spec: next and previous only, to save mobile data
    bgOpacity: 1,
    // Computers: the photo gets 80% of the window, and on big screens no more than fits between the
    // arrows. With room around it, it's clear you see all of it. Phones need every pixel.
    paddingFn: ({ x, y }) => {
      if (isTouchDevice() || x < 700) return { top: 0, bottom: 0, left: 0, right: 0 };
      const side = Math.max(x * 0.1, (x - LIGHTBOX_WIDTH) / 2 + ARROW);
      return { top: y * 0.1, bottom: y * 0.1, left: side, right: side };
    },
    loop: false,
    showHideAnimationType: 'zoom',
    // Zoom stops at the preview's real size (1 = 100%); beyond that it would only look blurry.
    // Clients who want more detail download the original.
    secondaryZoomLevel: 1,
    maxZoomLevel: 1,
    imageClickAction: 'zoom-or-close',
    tapAction: 'toggle-controls',
    clickToCloseNonZoomable: false, // clicking a video must play/pause it, not close the viewer
    zoom: false, // no zoom button; pinch, double-tap and click still zoom (up to 100%)
    closeTitle: 'Close',
    // Same ✕ as the gallery's own buttons; styled in gallery.css.
    closeSVG: icons.close,
    arrowPrevTitle: 'Previous',
    arrowNextTitle: 'Next',
    errorMsg: 'This photo could not be loaded.',
  });

  // Turn our photo objects into PhotoSwipe slides. Runs each time a slide is built, so it picks up
  // sizes the grid measured after the lightbox opened.
  pswp.addFilter('itemData', (_data, i) => {
    const photo = photos[i];
    if (photo.kind === 'video') {
      return { type: 'video', ...displaySize(photo), photo };
    }
    return {
      src: photo.lightboxSrc,
      msrc: photo.gridSrc, // already-loaded grid preview, shown while the large one loads
      ...displaySize(photo),
      alt: '',
      photo,
    };
  });
  pswp.addFilter('thumbEl', (thumbEl, _data, i) => grid.thumbnailFor(i) || thumbEl);

  setUpVideo(pswp);

  // If we had to guess the size, fix it once the real image is in.
  pswp.on('loadComplete', ({ content, isError }) => {
    const img = content.element;
    const photo0 = content.data.photo;
    if (isError && photo0?.lightboxFallback && photo0.lightboxSrc !== photo0.lightboxFallback) {
      // An R2 preview that fails: show FileBrowser's instead.
      photo0.lightboxSrc = photo0.lightboxFallback;
      photo0.lightboxEdge = CONFIG.lightboxLongEdge;
      pswp.refreshSlideContent(content.index);
      return;
    }
    if (isError || !img?.naturalWidth) return;
    const photo = content.data.photo;
    const wasGuessed = !photo.width;
    const ratioOff = photo.width &&
      Math.abs(photo.width / photo.height - img.naturalWidth / img.naturalHeight) > 0.01;
    if (wasGuessed || ratioOff) {
      photo.width = img.naturalWidth;
      photo.height = img.naturalHeight;
      pswp.refreshSlideContent(content.index);
    }
  });

  if (!viewOnly) pswp.on('uiRegister', () => {
    // Flag for editing: round button between ✕ and Download; filled when flagged.
    pswp.ui.registerElement({
      name: 'flag-button',
      title: 'Flag for editing (F)',
      ariaLabel: 'Flag for editing',
      order: 22,
      isButton: true,
      // Both icons stay in the button and CSS shows one. Swapping the icon's HTML instead would
      // remove the element under a finger that is just tapping it, and the tap would be lost.
      html: `<span class="icon-off">${icons.flag}</span><span class="icon-on">${icons.flagFilled}</span>`,
      onInit: (el) => {
        const refresh = () => {
          const on = isFlagged(hash, photos[pswp.currIndex].path);
          el.classList.toggle('is-flagged', on);
          el.setAttribute('aria-pressed', String(on));
          el.title = on ? 'Flagged for editing. Tap to unflag (F)' : 'Flag for editing (F)';
        };
        el.addEventListener('click', () => toggleFlag(hash, photos[pswp.currIndex].path));
        pswp.on('change', refresh);
        window.addEventListener('flags:change', refresh);
        pswp.on('destroy', () => window.removeEventListener('flags:change', refresh));
      },
    });

    if (canDownload) {
      pswp.ui.registerElement({
        name: 'download-button',
        title: 'Download original',
        ariaLabel: 'Download original',
        order: 25, // after the close button (20), so Download sits far right like in the gallery
        isButton: true,
        tagName: 'a',
        // Styled like the gallery's "Download zip" button (see gallery.css).
        html: `${icons.download}<span>Download</span>`,
        onInit: (el) => {
          el.setAttribute('download', '');
          pswp.on('change', () => {
            el.href = photos[pswp.currIndex].downloadHref;
          });
        },
      });
    }
    // Filename in the top bar, right after the counter ("6 / 441 · SHP04752.JPG"): clients use it
    // to tell Stef which photos they mean. Not at the bottom, where video controls live.
    pswp.ui.registerElement({
      name: 'filename',
      className: 'pswp__filename',
      appendTo: 'bar',
      order: 6, // the counter is 5
      onInit: (el) => {
        pswp.on('change', () => { el.textContent = photos[pswp.currIndex].name; });
      },
    });
  });

  // Phone back button / swipe-back should close the lightbox, not leave the folder.
  history.pushState({ lightbox: true }, '');
  let closedByHistory = false;
  const onPopState = () => {
    closedByHistory = true;
    pswp.close();
  };
  window.addEventListener('popstate', onPopState);

  pswp.on('close', () => {
    window.removeEventListener('popstate', onPopState);
    if (!closedByHistory && history.state?.lightbox) history.back();
    grid.revealPhoto(pswp.currIndex);
  });

  // Keyboard: F flags / unflags the current photo.
  if (!viewOnly) pswp.on('keydown', ({ originalEvent: e }) => {
    if (e.key === 'f' || e.key === 'F') {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      toggleFlag(hash, photos[pswp.currIndex].path);
    }
  });

  pswp.init();
  if (!viewOnly) setUpMenu(pswp, photos, hash, canDownload, extraItems); // needs pswp.element, which init() creates
  settleBeforeButtonTaps(pswp);
  actOnTouchRelease(pswp, {
    '.pswp__button--close': () => pswp.close(),
    '.pswp__button--flag-button': () => toggleFlag(hash, photos[pswp.currIndex].path),
    '.pswp__button--download-button': () => saveFiles([photos[pswp.currIndex]]),
  });
  return pswp;
}
