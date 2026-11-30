// The one place for settings. The gallery's own URL prefix (e.g. "/gallery/") is not set here:
// it comes from the <base href> in index.html, so moving the gallery means editing only that tag.

export const CONFIG = {
  // FileBrowser's public share API, on the same origin as the gallery.
  apiBase: '/public/api',

  // Preview sizes FileBrowser offers (see docs/API.md): small=160px, large=640px, xlarge=1024px.
  // Never use "original" here: it is the full file, and it ignores the share's download setting.
  gridSize: 'large',
  lightboxSize: 'xlarge',
  lightboxLongEdge: 1024,

  brandName: 'Stef Hartog Photography',

  // Flagged photos: "Send to Stef" shares file names separated by commas, for Lightroom's search
  // bar. false = "SHP04752", true = "SHP04752.JPG".
  flagListWithExtension: false,
  // Name used on the send button and in the message ("Send to Stef").
  photographerName: 'Stef',
};

// "/gallery/" (always with a trailing slash), taken from <base href>.
export const BASE_PATH = new URL(document.baseURI).pathname.replace(/\/?$/, '/');
