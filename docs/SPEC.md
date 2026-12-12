# Spec: SHP Client Gallery

## Goal

Clients get a link like `https://files.stefhartog.com/gallery/<shareHash>` and see their
photos in a fast, good-looking, mobile-first gallery. They can swipe through them and download
originals one at a time or all at once. Stef keeps working the way he does now: export from
Lightroom into a folder, create a share in FileBrowser, then send the gallery link.

## Must have (v1)

1. **Open a share by hash.** Read the share hash from the URL path. If the share is
   password-protected, show a branded password screen and pass the password on the way
   FileBrowser expects (see `docs/API.md`).
2. **Folder view.** Show subfolders as album tiles (with a cover thumbnail) and photos as a
   justified or masonry grid. Navigating subfolders updates the URL, so the back button works. There is no back link on
   the page for clients (admin mode keeps one): the phone's or browser's back is what people use.
   An album tile is its cover with two more photos stacked behind it (6 and 12 px up and to the
   right, darker), so it can't be mistaken for a single photo, plus a count line ("707 photos").
   The tile is 2:3, the shape of most portraits, so a portrait cover shows uncropped; anything
   taller is cropped from the bottom only (never through a head), landscape covers evenly at the sides.
   The two photos (from a third and two thirds of the way through; video stills when there are
   too few photos) and the count come from the R2 manifest; without one (not on R2 yet, admin
   mode) plain cards stand in and there is no count.
   The cover itself (chosen in admin mode, or the album's first photo) also comes from R2 for shares
   on R2 (`deliveryCover` in `api.js`), with both the 640 and 1600 px versions in `srcset`: covers
   are shown bigger than grid photos (up to ~370 pt, ~740 px on a sharp screen), so the browser
   picks the smallest that's sharp on that screen.
3. **Shooting order** (`js/order.js`), unless the folder has its own order ("Arrange" below):
   - by the date and time a photo was **taken**, for shares on R2 (the publisher reads it from the
     photo; FileBrowser doesn't give it);
   - what has no date (videos, photos whose date was left out on export, shares not on R2, admin mode)
     goes **by file name**, knowing that a camera's counter restarts after 9999: in a folder with
     numbers near both ends and a big hole in between, the low numbers come last;
   - albums, and everything in a portfolio, go by name (a portfolio mixes shoots).
   `mediaOrder` in config.js changes it.
4. **Lightbox** with PhotoSwipe: swipe on mobile, arrow keys on desktop, pinch to zoom.
   - On computers the page is at most 1200 px wide (the website 784 px), and the lightbox shows a photo
     at 80% of the window: with room around it, it's clear that you see all of it. On big screens the
     lightbox, with its buttons and arrows, is 1200 px wide too. On phones both use the full width.
   - Grid uses **small previews**. Lightbox uses **large previews**. Originals load only on download.
   - Preload the next and previous image.
5. **Downloads**
   - Per photo: a download button in the lightbox that saves the **original** file.
   - Labels say what you get: **"Download zip"** (one package to unpack; **"Download zips"** when
     it opens a choice of several albums; "Download “Album” as zip" in an album's menu) versus
     **"Download 12"** for a selection of separate files ("Download 12 files" on a computer).
   - Whole folder: a prominent "Download zip" button that uses FileBrowser's zip download, or
     the prebuilt zips on R2 for published shares (see "Fast delivery from Cloudflare R2").
   - Respect the share's download permission: hide the buttons if downloads are disabled.
6. **Soft save protection.** Block the right-click menu and the long-press save callout on
   previews (`contextmenu` handler plus `-webkit-touch-callout: none`), so clients use the
   download button and get the original. This is a nudge, not real protection.
7. **Branding.** SH monogram, dark theme, a clean typeface, the client folder name as the title.
7b. **First visit** (`js/welcome.js`): once per device, a small note under the logo with an arrow
   to it: "Welcome to your gallery! Tap the logo at any time for a short guide to viewing,
   downloading and flagging." It fades away after 4 seconds (or when the logo is tapped); the
   logo pulses gently meanwhile. Never in admin mode.
7c. **Expiry** (root folder only, not in admin mode): the line under the title ends with
   "Expires in 12 days" ("today"/"tomorrow" at the end; the exact date on hover), brighter in
   the last week. FileBrowser's public API doesn't give the expiry, so it comes
   from the R2 manifest (`expire`, written by the publisher). A share that isn't on R2 yet, or
   never expires, shows no expiry.
7d. **Server down.** A Cloudflare Worker (`deploy/offline-worker.js`) shows a "We'll be right back"
   page in the gallery's style when the home server doesn't answer, and opens the gallery by itself
   once it does. If only FileBrowser is down, the gallery says the same and keeps trying.
8. **States.** Loading skeletons, an empty folder message, and clear messages for an expired or
   invalid share and a wrong password.

## Added after v1

- **Video:** stills in the grid with play badge and duration; playback in the lightbox.
- **Flag for editing:** clients flag photos (grid selection, menu, or the lightbox flag button / F
  key). Flags stay on the client's device, per share. A flagged-only view lets them check the
  selection, and "Send to Stef" shares the file names, comma-separated and without extension, for
  pasting into Lightroom's search bar (share sheet on phones, clipboard elsewhere). No backend.
- **Folder names:** a leading `YYYY_MM_DD_` date is shown as its own line ("12 March 2025"),
  underscores become spaces. Photos stay in file-name order (`mediaOrder` in config.js).
- **Single-file shares** open as a gallery of one.
- **Admin mode** (`/gallery/admin`, Stef only): browses the whole FileBrowser source with Stef's
  own FileBrowser login (the browser's login cookie, same origin), and adds "Share link" to the
  album and photo menus and the folder's top bar. It copies an existing working link, or creates
  one with the same settings as FileBrowser's share form, except that new links expire after 30 days. Without that login FileBrowser refuses
  every admin request, so clients can't use it. No backend, no token in the code.
  **Logging in:** without that login, admin mode asks for the password right there (the user name is
  `adminUser` in `config.js`) and sends it the way FileBrowser's own login page does
  (`adminLogin` in `api.js`, see `docs/API.md`, "Login"). FileBrowser sets its cookie; the gallery keeps
  nothing.
  **Remove share link** (album menu, when the album has one; photo menu): after a confirm, deletes
  every share link of that folder or file (`DELETE /api/share?hash=…`); the publisher takes it off
  R2 on its next run.
- **Portfolio** (a view-only share, meant as the start of the website): "Portfolio link" in an
  album's menu in admin mode makes it, after a confirm. The link never expires and has downloads
  off; what makes it a portfolio is its title (`portfolioShare` in config.js, `isPortfolio` in
  `api.js`). On such a page:
  - the top bar has the logo (= home, the portfolio's front page) and "Stef Hartog Photography"
    where the buttons are otherwise;
  - albums and photos open, the lightbox swipes and zooms, videos play; nothing else. No
    selecting, flags, downloads, menus, help, welcome note, counts, dates, expiry or file names;
  - previews come from R2 like any share; the publisher never makes zips for it.
  A folder can have a client link and a portfolio link at the same time. Originals are only really
  private with the proxy rule in docs/DEPLOY.md, 4a; videos always stream the original.
- **Website** (being tested): a portfolio whose top folder has a `page.md` gets a landing page with
  cards for trips, genres and text pages (rates and contact), and trip pages with facts and fold-out
  questions. Everything is in the folder; see `docs/WEBSITE.md`. It can also run entirely on Cloudflare at
  its own address (`deploy/website-worker.js`), from a file the publisher makes; the code is the same, only
  `api.js` (where the data comes from) and `router.js` (addresses without a hash) know the difference.
- **R2 status** (admin mode): albums with a share link get a small cloud next to the link mark,
  read from the share's settings and its R2 manifest (`deliveryStatus` in `api.js`): check = ready
  (previews and zips on R2), dots = working (previews up, zips being built, or old previews being
  remade), outline = waiting (publisher not done yet; the manifest only appears when a share is
  complete, so there's no percentage), slashed = not on R2 (password, downloads off, custom link
  name, expired). The same words head the album's menu.
- **Album covers** (admin mode): "Use as album cover" on a photo or video in the menu. Stored as a
  hidden `.cover.json` (`{"cover": "<file name>"}`) in that folder; album tiles use it for
  everyone, falling back to FileBrowser's first photo when there is none. A folder that holds only
  albums and has no cover of its own shows the cover chosen for one of them (the first in name
  order that has one), else the first photo of the first album.
  To choose one for such a folder: open it, right-click an album → "Use as cover for <folder>" uses
  that album's picture. The path is stored relative to the folder ("Sub/SHP04821.jpg", or "Sub/"
  for FileBrowser's preview of that album), so it works in admin mode and in shares alike.
- **A cover image of its own:** a photo saved in a folder as `.cover.jpg` (hidden, so it's not in the
  grid, a zip or FileBrowser's share page) is that folder's cover, before a chosen one. Meant for the
  website's wide cards: a landscape picture made for them. Listings leave hidden files out, so the
  gallery asks for it by name (`getCover` in `api.js`). The publisher copies it for portfolio shares
  only (asking per folder costs a request each); elsewhere it comes from FileBrowser.
- **Arrange** (admin mode, on a computer; `js/arrange.js`): a button in a folder's top bar to drag
  its albums and photos into another order (or click one and use the arrow keys, Home and End).
  Stored as a hidden `.order.json` (`{"albums": [names], "files": [names]}`) in that folder, like
  the album cover, so everyone who opens the folder sees it. Anything not in the list (added or
  renamed later) comes after it, in the normal order. "Normal order" goes back and removes the
  file. Leaving with unsaved changes asks first. Fetched along with the folder's listing.
- **Prepare previews** (admin mode, album menu): goes through the album and all its subfolders and
  asks FileBrowser for every grid preview (640 px) with a HEAD request, 3 at a time, so FileBrowser
  makes and caches them before a client opens the link. Progress shows in the toast. Stops if the
  page is reloaded or closed.

## Fast delivery from Cloudflare R2 (in progress)

Full plan: `R2-DELIVERY-PLAN.md` (next to this repo). It adds one **server-side job**, the
publisher (`publisher/`), which the gallery never calls: the front end still only reads static
URLs.

- **Phase 0 (done):** Cloudflare caches the gallery's FileBrowser previews (`docs/DEPLOY.md`, 4b).
- **Phase 1 (built):** the publisher puts every live, public share's previews on R2 and writes
  `<hash>/manifest.json`. Since 2026-12-02 it makes photo previews itself from the originals:
  `grid` 640 px (low sharpening) and `view` 1600 px for the lightbox (standard sharpening), JPEG
  quality 75, 4:2:0, sRGB kept (`publisher/README.md`, "Previews"); videos keep FileBrowser's
  stills. The lightbox shows a `view` preview at 1600 px (`lightboxLongEdge` in `api.js`). The gallery loads the manifest (0.6 s at most) and takes a
  preview from `dl.stefhartog.com` when the file's `modified` still matches; otherwise, or if the
  R2 image fails, FileBrowser's. Password, no-download, expired and custom-alias shares
  are never published; a share stays on R2 as long as its link works.
- **Phase 2 (built):** "Download zip" zips, one per folder with only that folder's own files,
  never split by default (`ZIP_PART_GB=0`). The manifest's `zips` section lists them per folder,
  and only once all are up. "Download zip" in a folder uses its zips and those of every folder
  below it: one zip is a plain link, several open a "Which album?" menu (on a computer also "All,
  one after another"). No `zips` section: FileBrowser's zip as before.
  Before a download, the gallery checks the R2 zips against the folders as they are now
  (`zipChecks` in the manifest: per folder a file count plus a checksum of each file's name, size
  and date, worked out the same way by the publisher and by `api.js`). If anything was added,
  removed or re-exported since the zips were built (say, while the publisher wasn't running), it
  uses FileBrowser's zip instead, so a download is never out of date.
  The check is done shortly after the page opens, all folders at once, and remembered for 5 minutes, so
  the zip list opens right away. Tapped before it's ready: the button shows a spinner.
- **Zip sheet on phones** (`js/zipsheet.js`, `js/device.js`): every zip download on a touch device
  (Download zip, an album from the menu, a selection) first shows a short sheet: what a zip is,
  this phone's own steps afterwards (iPhone: Files → tap the zip → Select All → Save Images;
  Android: Extract), "only want a few? use Select", "Don't show this again" and "More help"
  (opens the help at Downloading). From 1 GB it always shows, with a warning that it's best on a
  computer with Wi-Fi. After tapping Download the steps stay on screen ("Downloading… Then:").
  On a computer there's no sheet.
- **Phase 3 (built): selections** download as separate files, never a zip, up to
  `CONFIG.selectionMaxBytes` (100 MB: they come off the NAS). The selection bar shows the size
  live ("34 of 100 MB"); selecting more is allowed for flagging, Download then says to deselect.
  iPhone: the files are loaded, then "Save to Photos" opens the share sheet (Save Images / Save
  Items into Photos); if that fails, they download one by one. Android and computers: separate
  downloads one after another. The limit is for several files at once: a single file always downloads.
  On iPhone a single photo or video (lightbox, menu, selection of one) also goes through Save to
  Photos; one over 100 MB downloads to the Files app instead, with a sheet that explains how to
  save it to Photos from there (Share → Save Video).
- **Hold and drag to select** (`js/grid.js`, `js/selection.js`): holding a photo selects it and
  starts selection mode; keep holding and drag to select everything between the first photo and
  the finger, with auto-scroll near the screen edges. No popup: Flag and Download are in the top
  bar, as in Google Photos. A tap opens a photo. Admin mode only: lifting after a single hold opens
  the menu with the admin items. Computers: right-click gives a menu (Flag, Download original,
  Adjust selection), Shift-click selects a range while selecting.
- Known gap: between a share being removed and the next publisher run (5 minutes), its R2 files
  are still reachable with the link; the publisher then deletes them and purges Cloudflare's cache.

## Nice to have (later)

- Grouping by subfolder on one page.
- Per-gallery intro text (could live next to the cover in `.cover.json`).

## Non-goals

- Uploading, editing or deleting files.
- User accounts, or any auth beyond FileBrowser's share password.
- Replacing FileBrowser's admin interface.

## Deployment

- `public/` is served by the reverse proxy at `/gallery/` on the FileBrowser domain, with a
  fallback to `index.html` for any `/gallery/*` path.
- Add an example config for that proxy to `docs/DEPLOY.md` once the proxy type is known
  (ask Stef: Nginx Proxy Manager, SWAG, Caddy, Traefik?).

## Acceptance check

On a phone over mobile data, a 100-photo share opens with a visible grid within about 2 s.
Swiping is smooth, a single original downloads, "Download zip" produces a working zip, and a
password-protected share works end to end.
