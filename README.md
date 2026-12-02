# SHP Client Gallery

A mobile-first client gallery for Stef Hartog Photography, built on top of FileBrowser Quantum shares.

- `CLAUDE.md`: project context and rules, for Claude Code and for you
- `docs/SPEC.md`: what the gallery must do
- `docs/API.md`: FileBrowser's public share endpoints (fill this in first)
- `public/`: everything that gets deployed

## Getting started with Claude Code

1. Open this folder in Claude Code.
2. First session: *"Read CLAUDE.md and docs/SPEC.md. Help me map the public share API into
   docs/API.md. Here are the network requests from one of my shares: …"*
3. Then: *"Build v1 from the spec, starting with the listing and the grid."*

## Local testing

```
python dev/devserver.py
```

Then open `http://localhost:8080/gallery/<shareHash>`. The dev server serves `public/` and
forwards everything else to `https://files.stefhartog.com` (set `SHP_UPSTREAM` to change it), so
it behaves like the real setup. Standard library only; Python 3.9+.

To try admin mode locally, log in to FileBrowser through the dev server first
(`http://localhost:8080/login`), then open `http://localhost:8080/gallery/admin`.

## Deploying

See `docs/DEPLOY.md`: a small `nginx:alpine` container on Unraid serves `public/` (config in
`deploy/nginx.conf`), and Nginx Proxy Manager on the router forwards `/gallery` on the
FileBrowser domain to it. Updating = copy the contents of `public/` to the server again.

## Code map

| File | What it does |
|---|---|
| `public/index.html` | Page shell. Its `<base href="/gallery/">` sets where the gallery lives. |
| `public/css/gallery.css` | All styling. Brand colours and fonts are at the top. |
| `public/js/config.js` | Settings: API path, preview sizes, brand name. |
| `public/js/main.js` | Start-up: reads the URL, loads the share, handles errors and passwords. |
| `public/js/api.js` | FileBrowser API calls and URLs (see `docs/API.md`). |
| `public/js/router.js` | Gallery URL ⇄ folder path, and in-page navigation. |
| `public/js/views.js` | Screens: loading, folder, password, messages. |
| `public/js/grid.js` | Justified photo/video grid (rows of equal height, built as previews load). |
| `public/js/selection.js` | Grid menu (Open, Download, Select) and selecting several items to flag or download (separate files, up to `selectionMaxBytes`). |
| `public/js/gestures.js` | Right-click and long-press detection (iOS has no native long-press event). |
| `public/js/menu.js` | The small pop-up menu and the short messages (toasts), shared by the grid and the lightbox. |
| `public/js/help.js` | "How this gallery works" panel, opened from the logo; pictures use the real buttons. |
| `public/js/zipsheet.js` | On phones, the sheet before a zip download: what a zip is, this phone's steps afterwards, a warning from 1 GB. |
| `public/js/savefiles.js` | Downloading a selection as separate files: iPhone through the share sheet (Save to Photos), elsewhere one after another. |
| `public/js/welcome.js` | First visit on a device: a short welcome under the logo, pointing at it for the guide; fades away after 4 seconds. |
| `public/js/site.js`, `page.js`, `css/site.css` | The website: landing page, trips and text pages from `page.md` files (`docs/WEBSITE.md`). |
| `deploy/website-worker.js`, `wrangler.jsonc` | The website on Cloudflare, at its own address (`docs/WEBSITE.md`). Not used by the galleries. |
| `public/js/order.js` | Shooting order: by date taken if known, else by name with the camera's counter restart. |
| `public/js/arrange.js` | Admin, on a computer: drag a folder's albums and photos into your own order. |
| `public/js/device.js` | Phone or computer, iPhone or Android, and the per-phone zip steps (shared by the zip sheet and the help). |
| `public/js/admin.js` | Admin mode (`/gallery/admin`): "Share link" for folders and files, on Stef's FileBrowser login. |
| `public/js/names.js` | Folder names for display: "2025_03_12_Anna_Studio" → "Anna Studio" + "12 March 2025". |
| `public/js/flags.js` | Photos flagged for editing (kept on the client's device) and the list for "Send to Stef". |
| `public/js/lightbox.js` | PhotoSwipe viewer with download button and filename; plays videos too. |
| `deploy/offline-worker.js` | Cloudflare Worker: the "back soon" page for when the home server is down (`docs/DEPLOY.md`, 4c). |
| `publisher/` | Server-side job (Unraid container) that copies live shares' previews to Cloudflare R2; see `publisher/README.md`. |
| `public/vendor/photoswipe/` | PhotoSwipe 5.4.4 (local copy, no CDN). |
