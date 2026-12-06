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
  // Shares on R2 have the publisher's own previews instead (publisher/publish.py, PREVIEWS):
  // "grid" 640 px and "view" 1600 px, made from the originals and sharpened for screen.
  deliveryPreviews: { large: 'grid', xlarge: 'view' },
  deliveryLongEdge: { grid: 640, view: 1600 },

  brandName: 'Stef Hartog Photography',

  // Order of photos and videos in a folder: 'taken' = by the date the photo was taken, if known (only
  // for shares on R2: the publisher reads it), otherwise by file name; 'name' = by file name;
  // 'created' = when the file landed on the server (copies and uploads can scramble that). Both
  // 'taken' and 'name' know that a camera's counter restarts after 9999 (js/order.js). Albums, and
  // everything in a portfolio, go by name.
  mediaOrder: 'taken',

  // Flagged photos: "Send to Stef" shares file names separated by commas, for Lightroom's search
  // bar. false = "SHP04752", true = "SHP04752.JPG".
  flagListWithExtension: false,
  // Name used on the send button and in the message ("Send to Stef").
  photographerName: 'Stef',

  // Downloading a selection: separate files (no zip), at most this many bytes at a time. They come
  // straight off the NAS, and on iPhone they're loaded into the phone first ("Save to Photos").
  // Selecting more is fine (for flagging); only Download stops at this.
  selectionMaxBytes: 100_000_000,

  // ---- Fast delivery from Cloudflare R2 (publisher/, R2-DELIVERY-PLAN.md) --------------------
  // Published shares have <deliveryBase>/<shareHash>/manifest.json; their previews then come from
  // R2. '' turns this off. The manifest gets deliveryTimeout ms; slower or missing means
  // FileBrowser as before.
  deliveryBase: 'https://dl.stefhartog.com',
  deliveryTimeout: 600,

  // ---- Admin mode: /gallery/admin, for Stef only ----------------------------------------------
  // Browses the whole FileBrowser source with his own FileBrowser login (log in to FileBrowser
  // first in the same browser) and adds "Share link" to the menus. Nothing secret lives here:
  // without that login, FileBrowser refuses every admin request.
  adminSlug: 'admin',          // the part after /gallery/ (share hashes are 22 random characters)
  adminApiBase: '/api',        // FileBrowser's logged-in API
  adminSource: 'files',        // FileBrowser source name
  adminUser: 'admin',          // FileBrowser user that admin mode logs in as (only the password is asked)
  adminRootName: 'All files',  // title of the top folder
  // Chosen album cover: a small hidden file in the folder, {"cover": "<file name>"}. Hidden files
  // don't show in shares or their zips, but the gallery can still read this one by name.
  coverFile: '.cover.json',
  // A folder's own cover image, hidden: put there by hand, shown only as the folder's cover (cards,
  // album tiles, the top of its page) and never in the grid or a zip. It goes before coverFile.
  coverImage: '.cover.jpg',
  // Order chosen with "Arrange" in admin mode, stored the same way: {"albums": [names], "files":
  // [names]}. A folder without one goes by mediaOrder (above).
  orderFile: '.order.json',
  // Settings for new share links: what FileBrowser's own share form sends with nothing changed
  // (captured 2026-11-30, see docs/API.md), except that links expire after 30 days.
  // Change here to change all new links. expires: '' = never.
  adminShareDefaults: {
    expires: '30', unit: 'days', password: '',
    disableAnonymous: false, disableDownload: false,
    allowModify: false, allowDelete: false, allowCreate: false, allowReplacements: false,
    maxBandwidth: 0, downloadsLimit: 0, quotaLimitBytes: 0, perUserDownloadLimit: false,
    shareTheme: 'default', disableFileViewer: false, disableThumbnails: false,
    showHidden: false, hideFileExt: '', allowedUsernames: [], keepAfterExpiration: false,
    hash: '', themeColor: '', banner: '', favicon: '',
    title: 'SHP - Files', description: 'A share has been sent to you to view or download.',
    quickDownload: true, hideNavButtons: false, disableShareCard: true, disableSidebar: false,
    enforceDarkLightMode: 'default', viewMode: 'gallery', enableOnlyOffice: false,
    shareType: 'normal', disableLoginOption: true,
    sidebarLinks: [
      { name: 'Share QR Code and Info', category: 'shareInfo', target: '#', icon: 'qr_code' },
      { name: 'Download', category: 'download', target: '#', icon: 'download' },
    ],
  },
  // Portfolio links ("Portfolio link" in admin mode): a view-only page for everyone, with no
  // buttons, downloads or menus. These settings replace the ones above. The title is what makes a
  // share a portfolio, for the gallery (isPortfolio in api.js) and for the publisher
  // (PORTFOLIO_TITLE in publish.py): keep those two the same.
  portfolioShare: {
    title: 'SHP - Portfolio', description: 'Photography by Stef Hartog',
    expires: '', disableDownload: true, quickDownload: false, sidebarLinks: [],
  },
  // The website on Cloudflare has no share hash; this stands in for it. Its folder on R2 is called the
  // same (WEBSITE in publish.py).
  websiteKey: 'website',
};

// True on the website's own address on Cloudflare: deploy/website-worker.js marks the page. The scripts
// are the same as here; only where the data comes from (api.js) and the addresses (router.js) differ.
export const IS_WEBSITE = document.documentElement.hasAttribute('data-website');

// "/gallery/" (always with a trailing slash), taken from <base href>.
export const BASE_PATH = new URL(document.baseURI).pathname.replace(/\/?$/, '/');
