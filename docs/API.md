# FileBrowser Quantum public share API

Recorded from the live server (v2.1.6-beta) on 2026-11-30, using the test share `TestGallery`
(84 JPEGs, no subfolders, no password). Sources: the browser's network log on
`/public/share/<hash>`, `curl` against the endpoints, and FileBrowser's own front-end bundle
(`/public/static/assets/store-*.js`). `/swagger` needs an admin login, so it was not used.

All paths are same-origin and start with `/public/api/`. Every call takes `hash=<shareHash>`.
`path` / `file` values are relative to the share root, start with `/`, and are URL-encoded.

## Status

| Item | Status |
|---|---|
| Share info, listing, previews, original download, zip | ✅ verified |
| Error for an unknown hash | ✅ verified (404) |
| Subfolder listing, folder covers, subfolder zip | ✅ verified |
| Expired share | ✅ verified (same 404 as an unknown hash) |
| Downloads disabled | ✅ verified (`disableDownload: true`, downloads 403) |
| Password: detection, missing/wrong password | ✅ verified (`hasPassword: true`, 401) |
| Password: images and downloads after unlocking | ✅ verified (HttpOnly cookie, see "Password flow") |
| Video: stills, playback, duration | ✅ verified (share `2026_10_25_Fruz_Bali`, H.264 MP4s), see "Video" |
| Video on a downloads-disabled share | ❓ not tested |

## Endpoints

| Purpose | Method + path | Params | Response notes |
|---|---|---|---|
| Share info | `GET /public/api/share/info` | `hash` | JSON: title, description, theme, `viewMode`, `shareType`. Works **without** a password. Optional flags, present only when true: `hasPassword`, `disableDownload`. **Expired and unknown** shares both give 404 `{"status":404,"message":"share hash not found"}`, so they can't be told apart. |
| Password | header on every request | `X-SHARE-PASSWORD: encodeURIComponent(pw)` | FileBrowser stores it in `localStorage["sharepass:<hash>"]` and adds the header to each `fetch`. Missing **and** wrong passwords both give 401 `{"status":401,"message":"could not authenticate share request"}`. So: no password sent yet → show the password screen; password sent → "wrong password". Previews and downloads also give 401 without it. |
| Listing | `GET /public/api/resources` | `path`, `hash` | JSON directory object, see below. Unknown path → 404. |
| Preview | `GET /public/api/resources/preview` | `path`, `hash`, `size`, optional `inline=true`, optional `viewToken` | JPEG. `Cache-Control: private`, `Last-Modified`. Sizes below. |
| Original download | `GET /public/api/resources/download` | `file`, `hash` | Original bytes, `Content-Disposition: attachment; filename="…"`. A plain `<a href>` works. **403** when the share has `disableDownload`. For video, `inline=true` gives 403 `"use /media/stream for audio and video"`; without `inline` the download works. |
| Video stream | `GET /public/api/media/stream` | `file`, `hash`, `viewToken` (from the listing; **required**) | `video/mp4`, `Accept-Ranges: bytes`, 206 for ranges, so `<video src>` can seek. Missing or wrong `viewToken` → 403. |
| File info + metadata | `GET /public/api/resources` | `path` (a file), `hash`, `metadata=true` | For video: `"metadata": {"duration": 38, "videoCodec": "h264", "audioCodec": "aac", "container": "mov,mp4,…"}` (duration in seconds). Only on single-file requests: the folder listing ignores `metadata=true`. |
| Zip download | `GET /public/api/resources/download` | `file` (repeatable), `hash`, `algo=zip` (or `tar.gz`) | `file=/` zips the whole share as `<FolderName>.zip`. Several `file=` params zip a selection. Has `Content-Length`, supports `Range`, and returns `X-Archive-Token`. A plain `<a href>` works. |

### Preview sizes (measured on a 2:3 portrait JPEG)

| `size` | Long edge | Bytes | Use |
|---|---|---|---|
| `small` (default; also any unknown value, e.g. `medium`) | 160 px | ~5 KB | too small for a sharp grid on a phone |
| `large` | 640 px | ~38 KB | **grid** |
| `xlarge` | 1024 px | ~83 KB | **lightbox** |
| `original` | full | ~2.6 MB | don't use; this is the original file |

**`HEAD` warms the cache.** A `HEAD` request on a preview URL makes FileBrowser generate and cache
it, but returns no image. Measured on uncached `xlarge` previews: HEAD ~0.65 s (generating), then
GET 17 ms (cached). The grid uses this to pre-generate the whole folder's `large` previews in the
background (`public/js/grid.js`).

All responses came back in ~15 ms once cached. The first request for an uncached image is slower
while FileBrowser generates it.

**Width and height are not in the listing.** PhotoSwipe needs them, so the gallery reads them from
the loaded grid image (`naturalWidth` / `naturalHeight`) and scales them up.

## Example responses

`GET /public/api/share/info?hash=…`

```json
{
  "shareTheme": "default",
  "title": "SHP - Files",
  "description": "A share has been sent to you to view or download.",
  "quickDownload": true,
  "disableSidebar": false,
  "shareURL": "http://files.stefhartog.com/public/share/<hash>",
  "disableShareCard": true,
  "enforceDarkLightMode": "default",
  "viewMode": "gallery",
  "shareType": "normal",
  "sidebarLinks": [ … ],
  "disableLoginOption": true
}
```

`GET /public/api/resources?path=%2F&hash=…` (trimmed)

```json
{
  "name": "TestGallery",
  "size": 199954432,
  "created": "2026-11-30T15:18:01.565016101+01:00",
  "modified": "2026-11-30T15:18:45.284409937+01:00",
  "type": "directory",
  "hidden": false,
  "hasPreview": true,
  "path": "/",
  "source": "<hash>",
  "hash": "<hash>",
  "files": [
    {
      "name": "SHP04752.JPG",
      "size": 2584576,
      "created": "2026-11-30T15:18:06.832184033+01:00",
      "modified": "2026-11-30T15:18:06.842184352+01:00",
      "type": "image/jpeg",
      "hidden": false,
      "hasPreview": true,
      "viewToken": "<token>"
    }
  ]
}
```

Notes:
- `name` of the root listing is the client folder name, so it is the gallery title.
- `type` is a MIME type for files and `"directory"` for folders.
- Subfolders come in a separate **`folders`** array. The key is absent when there are none.
  Folder items look like files but with `"type": "directory"` and no `viewToken`.
- A subfolder is listed with `path=/TestFolder1/` (with or without the trailing slash). Its
  response has `"path": "/TestFolder1/"` and `name` = the folder name.
- **Folder cover:** `preview?path=/TestFolder1/&size=large` returns a JPEG (FileBrowser picks the
  image), so album tiles need no extra logic.
- **Subfolder zip:** `download?file=/TestFolder1/&algo=zip` gives `TestFolder1.zip`.
- `viewToken` is the same for every file in a listing (it differs per share). FileBrowser adds it to
  preview URLs, probably so `<img>` tags work on password shares, where they can't send the header.

## Video

- **Listing:** videos are normal files with `type: "video/mp4"` and `hasPreview: true`. No size,
  duration or ratio in the listing.
- **Stills:** `preview?path=<video>&size=large|xlarge` returns a JPEG frame at the video's own aspect
  ratio (e.g. 360×640 for a 9:16 phone video), so ffmpeg is available in the container. FileBrowser's
  own page also passes `atPercentage=25` to pick the frame; the gallery uses the default.
- **Playback:** `media/stream` with the listing's `viewToken` (see table). Not tested: how long a
  `viewToken` stays valid. The gallery gets a fresh one with each folder load.
- **Fast start:** MP4s with the `moov` index at the front (`Fruz_door.mp4`) start fastest. Files with
  it at the end (`shp_6774.mp4`: `ftyp, free, mdat, …moov`) still play, because the browser fetches
  the end with a range request first, but they start a little slower. "Fast start" / "web optimised"
  on export fixes that.
- **Downloading** a video uses the normal `download` URL (without `inline`).

## No image sizes anywhere

Neither the folder listing nor `metadata=true` gives image width/height. The grid reads each
photo's shape from its `large` preview as it loads (see `public/js/grid.js`).

## ⚠️ Gotcha: `size=original` ignores `disableDownload`

On a share with downloads disabled, `preview?size=original` still returns the full original file
(200, 2.6 MB), while `download` correctly returns 403. The gallery must never request
`size=original`. This is a FileBrowser issue, not something the gallery can fix; the proxy can
(docs/DEPLOY.md, 4a). The publisher uses it on purpose to read a portfolio's originals. It may be
worth reporting upstream.

## Password flow

Verified on a password share, in a browser unlocked through FileBrowser's own share page:

1. `share/info` (no password needed) returns `"hasPassword": true`.
2. Send the password once as the `X-SHARE-PASSWORD` header (URL-encoded) on the listing request.
   A 401 means it was wrong.
3. Once a correct password has been sent, FileBrowser sets an **HttpOnly cookie** (invisible to
   `document.cookie`). With that cookie, every request for the share works **without** the header:
   the listing, `<img src>` previews, `<a href>` downloads and the zip.
4. Without the cookie (e.g. `fetch(..., {credentials: 'omit'})` or curl) the same URLs give 401.
   `viewToken` alone does **not** unlock anything.

How the gallery uses this:
- Keep the password in `localStorage["sharepass:<hash>"]`, the same key FileBrowser uses, and send the
  header on every `fetch` (the cookie may expire; the header is the reliable path).
- `<img>` and download links rely on the cookie, which the listing request has just set.
- If a later request returns 401, drop the stored password and show the password screen again.

Not tested: how long the cookie lasts, and exactly which request sets it (the listing is the first
authenticated request, so that's the safe assumption).

`POST /public/api/resources/view-token?viewToken=…&hash=…` and `GET /public/api/resources/view?file=…`
also appear in FileBrowser's own viewer. The gallery doesn't need them.

---

# Logged-in API (for a possible admin mode)

Mapped 2026-11-30 against v2.1.6-beta, logged in as Stef in a browser. Not used by the gallery yet.

## Login

FileBrowser keeps the login in an **HttpOnly cookie** on `files.stefhartog.com` (`document.cookie`
and `localStorage` hold no token). The gallery runs on the same origin, so a plain
`fetch('/api/…')` from the gallery is sent with Stef's login automatically: **no token in
front-end code**. Without that login every `/api/…` call answers `401`, so clients can never use
these endpoints. `GET /swagger/doc.json` (the full API description) also needs the login.

Logging in (what FileBrowser's own login page sends, read from its scripts on 2026-12-06):
`POST /api/auth/login?username=<name>&recaptcha=` with the headers `X-Password:
encodeURIComponent(password)` and `X-Secret: <two-step code, or empty>`. `200` sets the login cookie;
anything else is refused, with `{"message": …}`. Admin mode uses this for its own password field.

## Same requests as the public API, with `source` instead of `hash`

The source name is `files`; paths start at the source root (`/ShpResults/...`).

| What | Request |
|---|---|
| Folder listing | `GET /api/resources?source=files&path=/ShpResults/2026_11_28_EventLounge` |
| Preview (640 / 1024 px) | `GET /api/resources/preview?source=files&path=<file>&size=large\|xlarge` |
| Download | `GET /api/resources/download?source=files&file=<file>` |
| Video | `GET /api/media/stream` (parameters not checked yet) |

The listing has the same shape as the public one (`files`, `folders`, `created`, `hasPreview`),
plus **`isShared`** on each folder and file: whether a share link already exists for it.

## Shares

| What | Request |
|---|---|
| Create | `POST /api/share` with a JSON body (below) |
| Links for one path | `GET /api/share?source=files&path=<path>` → array of shares |
| All links | `GET /api/share/list` (an admin sees everyone's) |
| Delete | `DELETE /api/share?hash=<hash>` |
| Move a link to another path | `PATCH /api/share` with `{hash, path}` |

A share object has `hash`, `path`, `source`, `hasPassword`, `expire` (Unix seconds, `0` = never),
`downloads`, `shareURL`, `downloadURL` and all the settings below. `shareURL` comes back as
`http://files.stefhartog.com/public/share/<hash>` (FileBrowser's configured external URL is
http); the gallery link is `https://files.stefhartog.com/gallery/<hash>`.

### What FileBrowser's own share form sends (Stef's defaults)

Captured from the FileBrowser UI with nothing changed in the form. Sending this body with only
`path` changed makes a link identical to one made by hand:

```json
{
  "path": "/ShpResults/", "source": "files",
  "expires": "", "unit": "hours", "password": "",
  "disableAnonymous": false, "disableDownload": false,
  "allowModify": false, "allowDelete": false, "allowCreate": false, "allowReplacements": false,
  "maxBandwidth": 0, "downloadsLimit": 0, "quotaLimitBytes": 0, "perUserDownloadLimit": false,
  "shareTheme": "default", "disableFileViewer": false, "disableThumbnails": false,
  "showHidden": false, "hideFileExt": "", "allowedUsernames": [], "keepAfterExpiration": false,
  "hash": "", "themeColor": "", "banner": "", "favicon": "",
  "title": "SHP - Files", "description": "A share has been sent to you to view or download.",
  "quickDownload": true, "hideNavButtons": false, "disableShareCard": true,
  "disableSidebar": false, "enforceDarkLightMode": "default", "viewMode": "gallery",
  "enableOnlyOffice": false, "shareType": "normal", "disableLoginOption": true,
  "sidebarLinks": [
    { "name": "Share QR Code and Info", "category": "shareInfo", "target": "#", "icon": "qr_code" },
    { "name": "Download", "category": "download", "target": "#", "icon": "download" }
  ]
}
```

The UI also sends a `sessionId` header (its live-update channel); not needed: the gallery's
`POST` works without it. The `POST` answers with the new share object (`hash`, `path`, settings).
`expires: "30", unit: "days"` works (tested 2026-12-01: `expire` came back exactly 30 days
ahead). Admin mode uses that for new links (`adminShareDefaults` in config.js).

## Writing a small file (album covers, photo order)

| What | Request |
|---|---|
| Write / overwrite | `POST /api/resources?source=files&path=<folder>/.cover.json&override=true`, body = file contents |
| Read with contents | `GET /api/resources?source=files&path=<file>&content=true` → `content` holds the text |
| Delete | `DELETE /api/resources?source=files&path=<file>` |

**Hidden files in shares** (names starting with a dot), tested 2026-11-30: they are left out of
the share's folder listing (so also out of FileBrowser's own share page), but
`GET /public/api/resources?hash=…&path=/.cover.json&content=true` still returns the file with
its `content`. That's why the album cover lives in a hidden `.cover.json`. Missing file: 404.

**Gotcha: no `content` doesn't mean empty.** FileBrowser leaves `content` out when it doesn't see the file
as text (over 5% NUL bytes in the first 8 KB, or not valid UTF-8). A file that really is empty gives the
marker `empty-file-x6OlSil`. A view-only share has no way to the raw bytes of such a file: `/download` and
`/media/stream` answer 403, and the preview is a picture of the page (tested 2026-12-23).

## Single-file shares

A share of one file: `GET /public/api/share/info` says `singleFileShare: true`, and
`GET /public/api/resources?hash=…&path=/` returns **the file itself** (not a folder). The file
lives at path `/`: `preview?path=/` and `download?file=/` work, while `/<file name>` gives a 500.
