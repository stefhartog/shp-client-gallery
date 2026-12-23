#!/usr/bin/env python3
"""SHP publisher: copies live FileBrowser shares' previews and zips to Cloudflare R2.

What it does, every run (see R2-DELIVERY-PLAN.md, section 3):
  1. Lists FileBrowser's shares (API token, read only).
  2. Picks the eligible ones: every folder share that is live for clients, i.e. no password,
     downloads allowed, not expired, FileBrowser's own random hash (no custom alias). A share stays
     on R2 exactly as long as its link works: lengthening the expiry in FileBrowser keeps it there
     longer. A new share is published on the next run; changes to a published share wait until
     the folder has been quiet for SETTLE_MINUTES (newest file date or folder created/modified
     time), so an export into a live gallery isn't copied halfway. Portfolio shares (view-only, for
     the website; recognised by their title) have downloads off and get previews only, never zips.
  3. Reads each share through FileBrowser's public share API (the same listing the gallery sees,
     so hidden files like .cover.json are left out and the "modified" values match exactly).
     Portfolios also get each folder's hidden .cover.jpg (asked for by name), its own cover image.
  4. Makes two previews of every photo from its original and uploads them to R2: "grid" (640 px)
     and "view" (1600 px, the lightbox), resized with Lanczos, sharpened for screen, JPEG quality 75
     with the sRGB profile kept. Videos (and photos Pillow can't read) get FileBrowser's own stills
     instead. Only for files that are new or changed; previews of files that are gone are deleted.
  5. Builds one uncompressed zip per folder (only that folder's own files; never split unless
     ZIP_PART_GB is set) from the originals, and uploads them. A folder's zip is only rebuilt when its
     own files change.
  6. Writes <hash>/manifest.json last: its presence tells the gallery the previews are ready; its
     "zips" section appears once every folder's zip is up.
  7. Unpublishes shares that are no longer eligible (manifest first, then the rest), and purges
     every deleted or replaced URL from Cloudflare's cache.
  8. The website (the portfolio share with a page.md at the top, docs/WEBSITE.md): writes everything
     its pages need to website/site.json, with its own copies of the previews next to it. It then runs
     entirely on Cloudflare and never asks this server for anything. The models site (the project
     shp-models; the folder MODELS_FOLDER) goes the same way, to models/.

Run once:        python publish.py
Run forever:     python publish.py --loop          (every INTERVAL_SECONDS)
Try it safely:   python publish.py --dry-run       (reads everything, writes nothing)

Configuration comes from environment variables only; nothing secret is stored in this file.
"""

import argparse
import concurrent.futures
import datetime as dt
import hashlib
import io
import json
import logging
import os
import re
import shutil
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

from PIL import Image, ImageFilter, ImageOps

log = logging.getLogger("publisher")

# R2 preview sizes: our own, made from the original, tuned by eye on a phone (2026-12-02):
# long edge, and unsharp mask after the resize (radius px, percent, threshold) like Lightroom's
# "Sharpen for Screen" (grid: low, view: standard). JPEG quality 75, colour 4:2:0, progressive.
PREVIEWS = {
    "grid": {"edge": 640, "sharpen": (0.6, 60, 2)},
    "view": {"edge": 1600, "sharpen": (0.8, 100, 2)},
}
PREVIEW_SIZES = tuple(PREVIEWS)
PREVIEW_QUALITY = 75
FB_SIZE = {"grid": "large", "view": "xlarge"}  # FileBrowser's stand-ins (videos; unreadable photos)
OLD_PREVIEW_SIZES = ("large", "xlarge")        # copied from FileBrowser before 2026-12-02
PREVIEW_VERSION = 2                            # bump to remake every share's previews
SHARE_PICTURE = (1200, 630)                    # what WhatsApp, Instagram & co. show with a link
SHARE_CROP = {"portrait": 0.1, "landscape": 0.3}  # how much of what's cut off goes at the top: keeps heads whole
SHARE_VERSION = 1                              # bump to remake the website's share pictures
MANIFEST_VERSION = 1
PORTFOLIO_TITLE = "SHP - Portfolio"  # same as portfolioShare.title in public/js/config.js
PORTFOLIO_SETTLE_SECONDS = 10  # portfolios and the website: edited by hand, and no zips to rebuild
COVER_IMAGE = ".cover.jpg"  # a folder's own cover, hidden; same as coverImage in public/js/config.js
WEBSITE = "website"  # the website's folder on R2; same as websiteKey in public/js/config.js
MODELS = "models"  # the models site's folder on R2 (separate project, shp-models)
MODELS_FOLDER = "Website_Models"  # a portfolio link on a folder with this name is the models site
VIDEO_MAX_MB = 500  # bigger videos are left off the website: Cloudflare caches files up to 512 MB
VIDEO_CHUNK = 16 * 1024 ** 2  # videos are fetched from FileBrowser in pieces of this size
PREVIEW_CACHE = "public, max-age=86400"  # 1 day: caps exposure if a purge ever fails
ZIP_CACHE = "public, max-age=3600"       # 1 hour, same reason


# ---- Settings --------------------------------------------------------------------------------

def env(name, default=None, required=False):
    value = os.environ.get(name, default)
    if required and not value:
        sys.exit(f"Missing setting: {name} (see publisher/README.md)")
    return value


class Settings:
    def __init__(self):
        self.fb_url = env("FB_URL", required=True).rstrip("/")
        self.fb_token = env("FB_TOKEN", required=True)
        self.r2_endpoint = env("R2_ENDPOINT", required=True)
        self.r2_key_id = env("R2_KEY_ID", required=True)
        self.r2_secret = env("R2_SECRET", required=True)
        self.r2_bucket = env("R2_BUCKET", "shp-delivery")
        self.public_base = env("R2_PUBLIC_BASE", "https://dl.stefhartog.com").rstrip("/")
        self.cf_zone_id = env("CF_ZONE_ID", "")
        self.cf_api_token = env("CF_API_TOKEN", "")
        self.settle_minutes = float(env("SETTLE_MINUTES", "10"))
        self.interval = int(env("INTERVAL_SECONDS", "300"))
        self.parallel = int(env("PARALLEL_UPLOADS", "4"))
        self.state_file = env("STATE_FILE", "/data/state.json")
        self.zips = env("ZIPS", "on").lower() not in ("0", "off", "false", "no")
        part_gb = float(env("ZIP_PART_GB", "0"))  # 0 = never split: one zip per folder, however big
        self.zip_part_bytes = int(part_gb * 1024 ** 3) if part_gb > 0 else 1 << 62
        self.upload_kbps = int(env("UPLOAD_KBPS", "0"))  # kilobits per second for zips, 0 = no cap
        self.work_dir = env("WORK_DIR", os.path.join(os.path.dirname(self.state_file) or ".", "work"))
        if not (self.cf_zone_id and self.cf_api_token):
            log.warning("CF_ZONE_ID / CF_API_TOKEN not set: deleted files can stay reachable "
                        "from Cloudflare's cache for up to a day")


# ---- Small helpers ---------------------------------------------------------------------------

def version_of(modified):
    """Same as versionOf() in public/js/api.js: milliseconds since 1970 in base 36.

    The gallery puts this in preview URLs (?v=...), so the publisher must compute it the same way
    to purge exactly the URLs the gallery used. JavaScript keeps milliseconds and drops the rest.
    """
    if not modified:
        return None
    m = re.match(r"^(.*T\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)?$", modified)
    if not m:
        return None
    base, frac, tz = m.groups()
    when = dt.datetime.fromisoformat(base + ("+00:00" if tz in (None, "Z") else tz))
    ms = int(when.timestamp()) * 1000 + int((frac or "0")[:3].ljust(3, "0"))
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    out = ""
    while ms:
        ms, r = divmod(ms, 36)
        out = digits[r] + out
    return out or "0"


def parse_time(value):
    """FileBrowser time string -> aware datetime (fraction cut to microseconds)."""
    m = re.match(r"^(.*T\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)?$", value or "")
    if not m:
        return None
    base, frac, tz = m.groups()
    iso = base + (f".{frac[:6].ljust(6, '0')}" if frac else "") + ("+00:00" if tz in (None, "Z") else tz)
    return dt.datetime.fromisoformat(iso)


def quote_path(path):
    """URL-encode each segment of "/A b/c#d.jpg", keeping the slashes, exactly like the gallery's
    encodeURIComponent (which leaves ! ' ( ) * as they are)."""
    return "/".join(urllib.parse.quote(part, safe="!'()*") for part in path.split("/"))


def is_media(f):
    """What the gallery shows (views.js mediaKind): photos with a preview, and videos. Plus a folder's
    hidden cover image (COVER_IMAGE), which gets previews like a photo but is only used as its cover."""
    if f.get("hidden"):
        return f.get("name") == COVER_IMAGE and (f.get("type") or "").startswith("image/")
    t = f.get("type") or ""
    return (t.startswith("image/") and f.get("hasPreview")) or t.startswith("video/")


# ---- FileBrowser -----------------------------------------------------------------------------

# What FileBrowser answers for the text of a file that really is empty (getContent() in its files.go).
EMPTY_FILE = "empty-file-x6OlSil"
# Invisible characters an editor or network drive can leave behind in a text file.
JUNK = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u200b\ufeff]")


class FileBrowser:
    def __init__(self, s):
        self.s = s

    def _get(self, path, params=None, token=False, raw=False):
        url = f"{self.s.fb_url}{path}"
        if params:
            url += "?" + urllib.parse.urlencode(params)
        req = urllib.request.Request(url)
        if token:
            req.add_header("Authorization", f"Bearer {self.s.fb_token}")
        with urllib.request.urlopen(req, timeout=120) as res:
            body = res.read()
            return body if raw else json.loads(body)

    def shares(self):
        return self._get("/api/share/list", token=True)

    def listing(self, share_hash, path):
        return self._get("/public/api/resources", {"hash": share_hash, "path": path})

    def preview(self, share_hash, path, size):
        return self._get("/public/api/resources/preview",
                         {"hash": share_hash, "path": path, "size": size, "inline": "true"}, raw=True)

    def download(self, share_hash, path):
        """The original file, as an open response to read from."""
        query = urllib.parse.urlencode({"hash": share_hash, "file": path})
        return urllib.request.urlopen(f"{self.s.fb_url}/public/api/resources/download?{query}", timeout=120)

    def original_of_view_only(self, share_hash, path):
        """The original of a photo in a share with downloads off, or None. /download refuses those,
        but the preview with size=original still gives the file (docs/API.md, "Gotcha"). Should a
        newer FileBrowser close that gap, the photo simply gets FileBrowser's own previews."""
        try:
            return self.preview(share_hash, path, "original")
        except urllib.error.HTTPError as e:
            log.info("%s: %s: no original (%s), using FileBrowser's preview", share_hash, path, e.code)
            return None

    def save_video(self, share_hash, path, f, target):
        """Write a video to the file target. From /media/stream, like the player: /download refuses a
        view-only share. It only answers requests for a piece, so piece by piece."""
        query = urllib.parse.urlencode({"hash": share_hash, "file": path, "viewToken": f.get("viewToken") or ""})
        done, total = 0, None
        with open(target, "wb") as out:
            while total is None or done < total:
                req = urllib.request.Request(f"{self.s.fb_url}/public/api/media/stream?{query}",
                                             headers={"Range": f"bytes={done}-{done + VIDEO_CHUNK - 1}"})
                with urllib.request.urlopen(req, timeout=120) as res:
                    body = res.read()
                    size = int(res.headers["Content-Range"].rsplit("/", 1)[1])
                if not body or (total is not None and size != total):
                    raise RuntimeError("the video changed while it was being read")
                out.write(body)
                done, total = done + len(body), size

    def text(self, share_hash, path):
        """A small text file's contents, or None if it isn't there. ValueError if FileBrowser won't give
        the text: it then answers without any, just as if the file were empty, and a view-only share has
        no other way to get at the file. Publishing that would blank a page."""
        try:
            content = self._get("/public/api/resources",
                                {"hash": share_hash, "path": path, "content": "true"}).get("content")
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            raise
        if not content:
            raise ValueError(f"FileBrowser can't read {path} as text; save it again as plain text (UTF-8)")
        return "" if content == EMPTY_FILE else JUNK.sub("", content)

    def file_info(self, share_hash, path):
        """One file's details, also of a hidden one (which listings leave out), or None if it isn't there."""
        try:
            return self._get("/public/api/resources", {"hash": share_hash, "path": path})
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            raise

    def walk(self, share_hash, covers=False):
        """All files of a folder share as {path: file}, through the public listing, plus the
        folders' own created/modified times. (None, None) if it's a single-file share.
        covers: also each folder's hidden COVER_IMAGE, asked for by name (one request per folder, so
        only for portfolios, which are small).

        The folder times matter because copied files keep their original dates: a shoot from
        last year copied in today has only old file dates, but its folders are new."""
        root = self.listing(share_hash, "/")
        if root.get("type") and root["type"] != "directory":
            return None, None
        files, folder_times, queue, first = {}, [], ["/"], root
        while queue:
            path = queue.pop(0)
            listing = first if path == "/" else self.listing(share_hash, path)
            first = None
            folder_times += [listing.get("created"), listing.get("modified")]
            for f in listing.get("files") or []:
                if not f.get("hidden"):
                    files[path + f["name"]] = f
            cover = covers and self.file_info(share_hash, path + COVER_IMAGE)
            if cover:
                files[path + COVER_IMAGE] = {**cover, "name": COVER_IMAGE, "hidden": True}
            for d in listing.get("folders") or []:
                if not d.get("hidden"):
                    queue.append(f"{path}{d['name']}/")
        return files, folder_times


# ---- R2 and Cloudflare -----------------------------------------------------------------------

class Storage:
    def __init__(self, s, dry_run):
        import boto3  # only needed when actually talking to R2
        from botocore.config import Config
        self.s = s
        self.dry = dry_run
        self.r2 = boto3.client("s3", endpoint_url=s.r2_endpoint, aws_access_key_id=s.r2_key_id,
                               aws_secret_access_key=s.r2_secret, region_name="auto",
                               config=Config(retries={"max_attempts": 5, "mode": "standard"}))

    def put(self, key, body, content_type, cache_control):
        if self.dry:
            return
        self.r2.put_object(Bucket=self.s.r2_bucket, Key=key, Body=body,
                           ContentType=content_type, CacheControl=cache_control)

    def copy(self, source, key):
        """Copy a file within R2 (type and cache time come along); nothing is uploaded."""
        if not self.dry:
            self.r2.copy_object(Bucket=self.s.r2_bucket, Key=key,
                                CopySource={"Bucket": self.s.r2_bucket, "Key": source})

    def upload_file(self, key, filename, content_type, cache_control, disposition):
        """A big file (a zip or a video) from disk; boto3 splits it into parts by itself."""
        if self.dry:
            return
        from boto3.s3.transfer import TransferConfig
        chunk = 64 * 1024 ** 2
        if self.s.upload_kbps > 0:
            config, callback = TransferConfig(multipart_chunksize=chunk, max_concurrency=1), Throttle(self.s.upload_kbps)
        else:
            config, callback = TransferConfig(multipart_chunksize=chunk), None
        self.r2.upload_file(filename, self.s.r2_bucket, key, Config=config, Callback=callback,
                            ExtraArgs={"ContentType": content_type, "CacheControl": cache_control,
                                       "ContentDisposition": disposition})

    def delete(self, keys):
        keys = list(keys)
        for i in range(0, len(keys), 1000):
            if not self.dry:
                self.r2.delete_objects(Bucket=self.s.r2_bucket,
                                       Delete={"Objects": [{"Key": k} for k in keys[i:i + 1000]],
                                               "Quiet": True})

    def keys_under(self, prefix):
        pages = self.r2.get_paginator("list_objects_v2").paginate(Bucket=self.s.r2_bucket, Prefix=prefix)
        return [o["Key"] for page in pages for o in page.get("Contents", [])]

    def url(self, key):
        return f"{self.s.public_base}/{key}"


class Throttle:
    """boto3 progress callback that sleeps to stay under UPLOAD_KBPS, so a big zip upload leaves
    room on the home connection for clients and for Stef's own work."""

    def __init__(self, kbps):
        self.rate = kbps * 1000 / 8  # bytes per second
        self.start, self.sent = time.monotonic(), 0

    def __call__(self, n):
        self.sent += n
        ahead = self.sent / self.rate - (time.monotonic() - self.start)
        if ahead > 0:
            time.sleep(ahead)


class Purger:
    """Removes URLs from Cloudflare's cache. Failed batches are kept and retried next run."""
    BATCH = 30

    def __init__(self, s, state, dry_run):
        self.s, self.state, self.dry = s, state, dry_run

    def add(self, urls):
        pending = self.state.setdefault("purge_pending", [])
        pending.extend(u for u in urls if u not in pending)

    def flush(self):
        pending = self.state.get("purge_pending", [])
        if not pending or self.dry or not (self.s.cf_zone_id and self.s.cf_api_token):
            return
        api = f"https://api.cloudflare.com/client/v4/zones/{self.s.cf_zone_id}/purge_cache"
        left = []
        for i in range(0, len(pending), self.BATCH):
            batch = pending[i:i + self.BATCH]
            req = urllib.request.Request(api, method="POST", data=json.dumps({"files": batch}).encode(),
                                         headers={"Authorization": f"Bearer {self.s.cf_api_token}",
                                                  "Content-Type": "application/json"})
            try:
                with urllib.request.urlopen(req, timeout=30) as res:
                    if not json.loads(res.read()).get("success"):
                        raise RuntimeError("Cloudflare said no")
            except Exception as e:  # keep for the next run
                log.warning("purge failed for %d URLs (%s); will retry", len(batch), e)
                left.extend(batch)
        if len(pending) - len(left):
            log.info("purged %d URLs from Cloudflare's cache", len(pending) - len(left))
        self.state["purge_pending"] = left


# ---- Publishing ------------------------------------------------------------------------------

def preview_key(share_hash, size, path):
    return f"{share_hash}/previews/{size}{path}.jpg"


def preview_urls(storage, share_hash, path, modified, sizes=PREVIEW_SIZES):
    """The URLs the gallery uses for a file's previews (with ?v=), to purge when it changes."""
    v = version_of(modified)
    return [f"{storage.s.public_base}/{share_hash}/previews/{size}{quote_path(path)}.jpg" + (f"?v={v}" if v else "")
            for size in sizes]


def open_photo(original):
    """(image, colour profile) of an original photo's bytes, turned upright (EXIF orientation). Raises if
    Pillow can't read it."""
    img = Image.open(io.BytesIO(original))
    img = ImageOps.exif_transpose(img)
    icc = img.info.get("icc_profile")
    if img.mode != "RGB":
        img = img.convert("RGB")
        icc = icc if img.mode == "RGB" and icc and b"RGB " in icc[:24] else None
    return img, icc


def sharpened_jpeg(img, icc, sharpen):
    radius, percent, threshold = sharpen
    buf = io.BytesIO()
    img.filter(ImageFilter.UnsharpMask(radius=radius, percent=percent, threshold=threshold)).save(
        buf, "JPEG", quality=PREVIEW_QUALITY, subsampling=2, progressive=True, optimize=True,
        **({"icc_profile": icc} if icc else {}))
    return buf.getvalue()


def make_previews(original):
    """{size: JPEG bytes} for PREVIEWS, from an original photo's bytes. Raises if Pillow can't read
    it (then FileBrowser's previews are used). The colour profile is kept, so colours match the export."""
    img, icc = open_photo(original)
    out = {}
    for size, spec in PREVIEWS.items():
        scale = min(1.0, spec["edge"] / max(img.size))
        small = img if scale == 1.0 else img.resize(
            (max(1, round(img.size[0] * scale)), max(1, round(img.size[1] * scale))), Image.LANCZOS)
        out[size] = sharpened_jpeg(small, icc, spec["sharpen"])
    return out


def make_share_picture(original):
    """The wide picture that goes with a link to one of the website's pages, as JPEG bytes."""
    img, icc = open_photo(original)
    top = SHARE_CROP["portrait" if img.height > img.width else "landscape"]
    return sharpened_jpeg(ImageOps.fit(img, SHARE_PICTURE, Image.LANCZOS, centering=(0.5, top)), icc,
                          PREVIEWS["view"]["sharpen"])


def is_portfolio(share):
    """A view-only share for everyone (made with "Portfolio link" in admin mode)."""
    return share.get("title") == PORTFOLIO_TITLE


def eligible(share, now):
    """Why a share isn't published, or None if it may be."""
    if share.get("hasPassword"):
        return "has a password"
    if share.get("disableDownload") and not is_portfolio(share):
        return "downloads off"
    if share.get("customHash"):
        return "custom alias"
    if share.get("expire") and share["expire"] <= now.timestamp():
        return "expired"
    if share.get("pathExists") is False:
        return "folder missing"
    return None


def publish_share(share_hash, share_name, expire, checks, files, fb, storage, purger, record, s, dry,
                  portfolio=False):
    """Copy new/changed previews and zips, remove gone ones, write the manifest. Returns the new
    record. "zipsComplete" false means some zip failed; the next run tries those again."""
    started = time.monotonic()
    done = copy_previews(share_hash, files, fb, storage, purger, record, portfolio)
    taken = {} if portfolio else read_taken(share_hash, files, fb, record, s)  # a portfolio goes by name

    # Zips (one per folder). While any is being rebuilt the manifest has no "zips", so the gallery
    # uses FileBrowser's zip and never a stale or half-published set.
    keep, todo, stale = plan_zips(files if s.zips and not portfolio else {}, record.get("zips", {}), s.zip_part_bytes)
    if dry:
        if todo:
            log.info("%s: would build %d zips", share_hash,
                     sum(len(split_parts(items, s.zip_part_bytes)) for _, items, _ in todo))
        todo = []
    if todo or stale:
        write_manifest(share_hash, storage, purger, done, None, expire, checks, taken)
    zips, complete = dict(keep), True
    if todo:
        built, complete = build_zips(share_hash, share_name, todo, fb, storage, s)
        zips.update(built)
    published_at = write_manifest(share_hash, storage, purger, done, zips if complete else None, expire, checks, taken)
    delete_old_previews(share_hash, storage, purger, record.pop("_oldPreviews", None))
    live = {p["key"] for z in zips.values() for p in z["parts"]}
    stale = [p for p in stale if p["key"] not in live]  # a rebuild with the same content keeps its key
    if stale:  # only now: the new manifest no longer points at them
        storage.delete(p["key"] for p in stale)
        purger.add(zip_url(storage, p["key"]) for p in stale)

    took = int(time.monotonic() - started)
    log.info("%s: done in %d:%02d; %d previews%s on R2", share_hash, took // 60, took % 60, len(done),
             f", {sum(len(z['parts']) for z in zips.values())} zips" if zips else "")
    return {"previews": done, "zips": zips, "zipsComplete": complete, "zipPartBytes": s.zip_part_bytes,
            "publishedAt": published_at, "expire": expire, "zipChecks": checks,
            "previewVersion": PREVIEW_VERSION, "taken": taken}


def zips_out_of_date(record, s, portfolio=False):
    """True when the share's zips need work although its files didn't change: a failed zip, a new
    ZIP_PART_GB, or zips still on R2 that shouldn't be (ZIPS switched off, or now a portfolio)."""
    if not s.zips or portfolio:
        return bool(record.get("zips"))
    return not record.get("zipsComplete") or record.get("zipPartBytes") != s.zip_part_bytes


def write_manifest(share_hash, storage, purger, previews, zips, expire, checks, taken):
    """<hash>/manifest.json: what the gallery may take from R2. Returns its publishedAt.
    expire: the share link's expiry (Unix seconds, 0 = never), for the gallery's "Expires in N days"
    line: the public share API doesn't tell the gallery when a link expires.
    checks: folder_check() of each zipped folder as it was when its zip was built. The gallery
    compares them with the folders as they are now and uses FileBrowser's zip if anything changed
    (files added, removed or re-exported while the publisher wasn't running)."""
    manifest = {
        "version": MANIFEST_VERSION,
        "hash": share_hash,
        "publishedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "base": f"{storage.s.public_base}/{share_hash}/",
        "expire": expire,
        "previews": {"sizes": list(PREVIEW_SIZES), "files": previews},
    }
    dates = {p: v[1] for p, v in taken.items() if v[1]}
    if dates:
        manifest["taken"] = dates  # the gallery puts photos in this order (shootingOrder in order.js)
    if zips:
        prefix = f"{share_hash}/"
        manifest["zips"] = {folder: [{**p, "key": p["key"][len(prefix):]} for p in zips[folder]["parts"]]
                            for folder in sorted(zips)}
        manifest["zipChecks"] = {folder: checks[folder] for folder in sorted(zips) if folder in checks}
    storage.put(f"{share_hash}/manifest.json", json.dumps(manifest, separators=(",", ":")).encode(),
                "application/json", "no-cache")
    purger.add([storage.url(f"{share_hash}/manifest.json")])
    return manifest["publishedAt"]


# ---- Date taken, for the order of the photos --------------------------------------------------

def taken_of(head):
    """When a photo was taken, from its first bytes (the EXIF sits at the start): text that sorts in
    time order, "2026-11-26T23:27:10.123", or "" if the photo doesn't say (stripped on export)."""
    try:
        exif = Image.open(io.BytesIO(head)).getexif().get_ifd(0x8769)
        date = str(exif.get(0x9003) or "").strip("\0 ")       # DateTimeOriginal "2026:11:26 23:27:10"
        part = str(exif.get(0x9291) or "").strip("\0 ")       # SubSecTimeOriginal "123": bursts
    except Exception:  # not a format Pillow reads
        return ""
    if not re.fullmatch(r"[12]\d{3}:\d\d:\d\d \d\d:\d\d:\d\d", date):
        return ""
    part = part if part.isdigit() else ""
    return f"{date[:10].replace(':', '-')}T{date[11:]}.{part[:3].ljust(3, '0')}"


def taken_todo(files, record):
    """The photos whose date taken hasn't been read yet, or that changed since."""
    known = record.get("taken", {})
    return [p for p, f in files.items() if is_media(f) and (f.get("type") or "").startswith("image/")
            and known.get(p, [None])[0] != f.get("modified")]


def read_taken(share_hash, files, fb, record, s):
    """{path: [modified, date taken or ""]} of every photo, reading only the new and changed ones, and
    of those only the start of the file."""
    known = {p: v for p, v in record.get("taken", {}).items() if p in files}
    todo = taken_todo(files, record)
    if not todo:
        return known

    def read(path):
        try:
            with fb.download(share_hash, path) as res:
                return path, taken_of(res.read(256 * 1024))
        except OSError as e:  # also every network error; tried again on the next run
            log.warning("%s: can't read the date of %s (%s)", share_hash, path, e)
            return path, None

    done = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=s.parallel) as pool:
        for path, taken in pool.map(read, todo):
            if taken is not None:
                known[path] = [files[path].get("modified"), taken]
                done += 1
    if done:
        log.info("%s: read the date taken of %d photos", share_hash, done)
    return known


def copy_previews(share_hash, files, fb, storage, purger, record, portfolio=False):
    """Make new/changed previews, remove gone ones. Returns {path: modified} of what's on R2.
    The record's "previewVersion" says which kind they are; an older kind is redone for every
    file, and the old files are deleted once the new ones are up."""
    media = {p: f for p, f in files.items() if is_media(f)}
    done = dict(record.get("previews", {}))  # path -> modified already on R2
    old = {}
    if record.get("previewVersion") != PREVIEW_VERSION:
        old, done = done, {}  # remake everything; the old ones go after (below)

    todo = [(p, f) for p, f in media.items() if done.get(p) != f.get("modified")]
    gone = [p for p in done if p not in media]

    def from_filebrowser(path):
        return {size: fb.preview(share_hash, path, FB_SIZE[size]) for size in PREVIEW_SIZES}

    def copy(item):
        path, f = item
        try:
            bodies = None
            if (f.get("type") or "").startswith("image/"):
                if portfolio:
                    original = fb.original_of_view_only(share_hash, path)
                else:
                    with fb.download(share_hash, path) as res:
                        original = res.read()
                try:
                    bodies = make_previews(original) if original else None
                except Exception as e:  # not a format Pillow reads (HEIC, RAW, ...)
                    log.info("%s: %s: using FileBrowser's preview (%s)", share_hash, path, e)
            if bodies is None:
                bodies = from_filebrowser(path)
            for size, body in bodies.items():
                storage.put(preview_key(share_hash, size, path), body, "image/jpeg", PREVIEW_CACHE)
        except urllib.error.URLError as e:
            # FileBrowser couldn't give the original or a preview: leave it out of the manifest (the
            # gallery then uses FileBrowser for it) and try again next run.
            log.warning("%s: no preview for %s (%s)", share_hash, path, getattr(e, "code", e))
            return path, None
        return path, f.get("modified")

    if todo:
        log.info("%s: making previews of %d files", share_hash, len(todo))
    last_report = time.monotonic()
    copied = failed = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=storage.s.parallel) as pool:
        for path, modified in pool.map(copy, todo):
            if time.monotonic() - last_report >= 60:  # progress about once a minute
                last_report = time.monotonic()
                log.info("%s: %d of %d previews made", share_hash, copied + failed, len(todo))
            if modified is None:
                failed += 1
                continue
            copied += 1
            if done.get(path):  # replaced: the old ?v= URLs may be cached
                purger.add(preview_urls(storage, share_hash, path, done[path]))
            done[path] = modified

    if gone:
        log.info("%s: removing previews of %d files that are gone", share_hash, len(gone))
        storage.delete(preview_key(share_hash, size, p) for p in gone for size in PREVIEW_SIZES)
        for p in gone:
            purger.add(preview_urls(storage, share_hash, p, done.pop(p)))

    if todo:
        log.info("%s: previews done, %d made%s", share_hash, copied,
                 f" ({failed} without preview, retried next run)" if failed else "")
    if old:
        # The previous kind of previews, now replaced. Safe to delete only after the new manifest is
        # up, so this returns them for publish_share to remove at that point.
        record["_oldPreviews"] = old
    return done


def delete_old_previews(share_hash, storage, purger, old):
    """Removes the previous kind of previews (and any of their cached copies)."""
    if not old:
        return
    log.info("%s: removing %d old-style previews", share_hash, len(old))
    storage.delete(k for size in OLD_PREVIEW_SIZES for k in storage.keys_under(f"{share_hash}/previews/{size}/"))
    for p, modified in old.items():
        purger.add(preview_urls(storage, share_hash, p, modified, OLD_PREVIEW_SIZES))


# ---- Zips: one per folder, with only that folder's own files (R2-DELIVERY-PLAN.md, section 2) ----

def folder_of(path):
    return path.rsplit("/", 1)[0] + "/"


def plan_zips(files, old, part_bytes):
    """Which folders' zips are still good (keep), which need building (todo), and which old zip
    parts can go once the new manifest is up (stale). A folder's zip only changes when its own
    files (or their split into parts) do, so a re-export of one folder rebuilds just that folder."""
    by_folder = {}
    for p in sorted(files):
        by_folder.setdefault(folder_of(p), []).append((p, files[p]))
    keep, todo = {}, []
    for folder, items in by_folder.items():
        # The folder's files plus how they're split: a new ZIP_PART_GB only rebuilds folders it
        # actually splits differently.
        split = [len(g) for g in split_parts(items, part_bytes)]
        fp = hashlib.sha256(f"{fingerprint(dict(items))}:{split}".encode()).hexdigest()[:12]
        if old.get(folder, {}).get("fp") == fp:
            keep[folder] = old[folder]
        else:
            todo.append((folder, items, fp))
    stale = [p for folder, z in old.items() if folder not in keep for p in z["parts"]]
    return keep, todo, stale


def split_parts(items, limit):
    """Split a folder's files into parts of at most `limit` bytes, on file boundaries."""
    parts, current, size = [], [], 0
    for item in items:
        n = int(item[1].get("size") or 0)
        if current and size + n > limit:
            parts.append(current)
            current, size = [], 0
        current.append(item)
        size += n
    return parts + ([current] if current else [])


def zip_name(share_name, folder, part, parts):
    """The name the client's download gets: "2026_11_28_EventLounge - Party - Late.zip"."""
    name = " - ".join([share_name] + [x for x in folder.split("/") if x])
    return name + (f" (part {part} of {parts})" if parts > 1 else "") + ".zip"


def content_disposition(name):
    """attachment with the zip's name: plain filename for old browsers, filename* for the rest."""
    plain = "".join(c if 32 <= ord(c) < 127 and c not in '"\\' else "_" for c in name)
    return f"attachment; filename=\"{plain}\"; filename*=UTF-8''{urllib.parse.quote(name, safe='')}"


def zip_url(storage, key):
    return f"{storage.s.public_base}/{quote_path(key)}"


def zip_time(modified):
    """Zip entries carry the file's own date (as FileBrowser shows it, in its own time zone)."""
    t = parse_time(modified)
    if not t or t.year < 1980:
        return (1980, 1, 1, 0, 0, 0)
    return (t.year, t.month, t.day, t.hour, t.minute, t.second)


def write_zip(fb, share_hash, share_name, items, target):
    """Uncompressed zip (photos and videos don't compress). Entry paths start with the share's
    folder name, so unpacking any set of a share's zips rebuilds the same folder structure."""
    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_STORED, allowZip64=True) as zf:
        for path, f in items:
            info = zipfile.ZipInfo(share_name + path, date_time=zip_time(f.get("modified")))
            info.compress_type = zipfile.ZIP_STORED
            info.external_attr = 0o644 << 16
            info.file_size = int(f.get("size") or 0)  # lets zipfile pick ZIP64 for huge files
            with fb.download(share_hash, path) as res, zf.open(info, "w") as out:
                shutil.copyfileobj(res, out, 1024 * 1024)


def build_zips(share_hash, share_name, todo, fb, storage, s):
    """Build and upload the zips in `todo`, one folder at a time, so WORK_DIR only ever holds one
    part. Returns ({folder: record}, complete)."""
    os.makedirs(s.work_dir, exist_ok=True)
    tmp = os.path.join(s.work_dir, f"{share_hash}.zip.tmp")
    total = sum(len(split_parts(items, s.zip_part_bytes)) for _, items, _ in todo)
    log.info("%s: building %d zips", share_hash, total)
    built, complete = {}, True
    for folder, items, fp in todo:
        groups = split_parts(items, s.zip_part_bytes)
        parts = []
        try:
            for i, group in enumerate(groups, 1):
                started = time.monotonic()
                label = "files" if len(groups) == 1 else f"files-part{i}of{len(groups)}"
                key = f"{share_hash}/zips{folder}{label}-{fp}.zip"  # new key per version: no stale cache
                name = zip_name(share_name, folder, i, len(groups))
                write_zip(fb, share_hash, share_name, group, tmp)
                size = os.path.getsize(tmp)
                storage.upload_file(key, tmp, "application/zip", ZIP_CACHE, content_disposition(name))
                parts.append({"key": key, "name": name, "size": size, "files": len(group),
                              "part": i, "parts": len(groups)})
                took = int(time.monotonic() - started)
                log.info("%s: zip %s: %d files, %d MB, in %d:%02d", share_hash, name, len(group),
                         size // 1024 ** 2, took // 60, took % 60)
        except Exception as e:  # leave this folder out; the next run tries it again
            log.warning("%s: zip of %s failed (%s); FileBrowser's zip is used until it works",
                        share_hash, folder, e)
            storage.delete(p["key"] for p in parts)
            complete = False
            continue
        finally:
            if os.path.exists(tmp):
                os.remove(tmp)
        built[folder] = {"fp": fp, "parts": parts}
    return built, complete


def unpublish(share_hash, storage, purger, record, reason):
    log.info("%s: unpublishing (%s)", share_hash, reason)
    manifest = f"{share_hash}/manifest.json"
    storage.delete([manifest])  # first: the gallery falls back to FileBrowser straight away
    storage.delete(k for k in storage.keys_under(f"{share_hash}/") if k != manifest)
    purger.add([storage.url(manifest)])
    sizes = PREVIEW_SIZES if record.get("previewVersion") == PREVIEW_VERSION else OLD_PREVIEW_SIZES
    for p, modified in record.get("previews", {}).items():
        purger.add(preview_urls(storage, share_hash, p, modified, sizes))
    purger.add(zip_url(storage, p["key"]) for z in record.get("zips", {}).values() for p in z["parts"])


# ---- The website (docs/WEBSITE.md) --------------------------------------------------------------

MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")


def top_lines(text):
    """The "Name: value" lines at the top of a page.md as {name in lower case: value}, read like
    parsePage() in public/js/page.js does."""
    found = {}
    for line in (text or "").lstrip("\ufeff").strip().splitlines():
        m = re.match(r"^([A-Z][A-Za-z ]{0,24}):\s+(.+)$", line.strip())
        if not m:
            break
        found[m[1].lower()] = m[2].strip()
    return found


def until_of(text):
    """The date on a page.md's "Until:" line ("1 March 2027" or "2027-03-01"), or None."""
    value = top_lines(text).get("until", "")
    iso = re.fullmatch(r"(\d{4})-(\d\d?)-(\d\d?)", value)
    words = re.fullmatch(r"(\d\d?)\s+([A-Za-z]{3,})\.?\s+(\d{4})", value)
    try:
        if iso:
            return dt.date(int(iso[1]), int(iso[2]), int(iso[3]))
        if words:
            return dt.date(int(words[3]), MONTHS.index(words[2][:3].lower()) + 1, int(words[1]))
    except ValueError:  # no such month or day
        pass
    return None


def read_json(fb, share_hash, path):
    """One of the gallery's small hidden files (.cover.json, .order.json), or {}."""
    try:
        value = json.loads(fb.text(share_hash, path) or "{}")
    except ValueError:
        return {}
    return value if isinstance(value, dict) else {}


def read_website(fb, share_hash, previews, today):
    """Everything the website's pages need: ({folder: its listing, text, cover and order}, {photo or
    video: modified}, {video: its listing entry}). Folders whose "Until" date has passed are left out with all that's in them, so a finished
    trip or a template isn't on the web at all. previews: the share's previews on R2."""
    folders, photos, videos, queue = {}, {}, {}, ["/"]
    while queue:
        path = queue.pop(0)
        listing = fb.listing(share_hash, path)
        files = [f for f in listing.get("files") or [] if not f.get("hidden")]
        page = next((f["name"] for f in files if f["name"].lower() == "page.md"), None)
        text = fb.text(share_hash, path + page) if page else None
        if page and text is None:
            raise RuntimeError(f"can't read {path}{page}")
        until = until_of(text)
        if path != "/" and until and until < today:
            continue
        shown = []
        for f in sorted(files, key=lambda f: f["name"]):
            if not is_media(f):
                continue
            is_video = f["type"].startswith("video/")
            if is_video and not f["name"].lower().endswith((".mp4", ".m4v")):
                log.warning("website: %s%s left out: only mp4 plays everywhere", path, f["name"])
            elif is_video and (f.get("size") or 0) > VIDEO_MAX_MB * 1024 ** 2:
                log.warning("website: %s%s left out: %d MB is more than %d MB, export it smaller",
                            path, f["name"], f["size"] // 1024 ** 2, VIDEO_MAX_MB)
            elif previews.get(path + f["name"]) == f.get("modified"):
                photos[path + f["name"]] = f["modified"]
                if is_video:
                    videos[path + f["name"]] = f
                shown.append({"name": f["name"], "type": f["type"], "modified": f["modified"]})
        subfolders = sorted((d for d in listing.get("folders") or [] if not d.get("hidden")), key=lambda d: d["name"])
        cover = read_json(fb, share_hash, f"{path}.cover.json").get("cover")
        if previews.get(path + COVER_IMAGE):  # its own cover image goes before a chosen photo
            photos[path + COVER_IMAGE] = previews[path + COVER_IMAGE]
            cover = COVER_IMAGE
        folders[path] = {
            "name": listing.get("name"), "modified": listing.get("modified"), "page": text,
            "cover": cover,
            "order": read_json(fb, share_hash, f"{path}.order.json") or None,
            "files": shown,
            "folders": [{"name": d["name"], "modified": d.get("modified")} for d in subfolders],
        }
        queue += [f"{path}{d['name']}/" for d in subfolders]
    for path, folder in folders.items():
        folder["folders"] = [d for d in folder["folders"] if f"{path}{d['name']}/" in folders]
    return folders, photos, videos


def cover_photo(folders, photos, path):
    """The photo that stands for a page: its chosen cover, else its first photo, else the cover of the
    first page inside it that has one. None without photos. (Like albumCover in public/js/views.js.)"""
    folder = folders.get(path)
    if not folder:
        return None
    chosen = folder["cover"] or ""
    if path + chosen in photos:
        return path + chosen
    if chosen.endswith("/") and path + chosen in folders:
        return cover_photo(folders, photos, path + chosen)
    first = next((f["name"] for f in folder["files"] if not f["type"].startswith("video/")), None)
    if first:
        return path + first
    for sub in folder["folders"]:
        cover = cover_photo(folders, photos, f"{path}{sub['name']}/")
        if cover:
            return cover
    return None


def add_share_pictures(site, share_hash, folders, photos, fb, storage, known):
    """Gives every page with photos its "share": the picture shown when its link is sent to someone. The
    name depends on the photo, so another cover means another address and no app can show the old one
    from memory. known: the ones already on R2. Returns the ones in use."""
    used = set()
    for path, folder in folders.items():
        cover = cover_photo(folders, photos, path) if path != "/" else None
        if not cover:  # the Worker uses the logo for the home page and pages without photos
            continue
        name = hashlib.sha256(f"{SHARE_VERSION}\0{cover}\0{photos[cover]}".encode()).hexdigest()[:16]
        key = f"share/{name}.jpg"
        if key not in known and key not in used:
            try:
                original = (fb.original_of_view_only(share_hash, cover)
                            or fb.preview(share_hash, cover, FB_SIZE["view"]))
                storage.put(f"{site}/{key}", make_share_picture(original), "image/jpeg", PREVIEW_CACHE)
            except Exception as e:  # the page goes without a picture; tried again on the next run
                log.warning("%s: no share picture of %s (%s)", site, cover, e)
                continue
        used.add(key)
        folder["share"] = key
    return used


def add_videos(site, share_hash, folders, videos, fb, storage, known):
    """Puts the pages' videos on R2 as they are, and gives each its "video": where it is. Like the share
    pictures, a changed video gets another name. One that fails is left out and tried again on the
    next run. known: the ones already on R2. Returns the ones in use."""
    used = set()
    for path, folder in folders.items():
        shown = []
        for item in folder["files"]:
            f = videos.get(path + item["name"])
            if f:
                name = hashlib.sha256(f"{path}{f['name']}\0{f.get('size')}\0{f['modified']}".encode()).hexdigest()[:16]
                key = f"videos/{name}.mp4"
                if key not in known and key not in used:
                    os.makedirs(storage.s.work_dir, exist_ok=True)
                    tmp = os.path.join(storage.s.work_dir, "website-video.tmp")
                    try:
                        log.info("%s: uploading %s%s (%d MB)", site, path, f["name"], (f.get("size") or 0) // 1024 ** 2)
                        fb.save_video(share_hash, path + f["name"], f, tmp)
                        storage.upload_file(f"{site}/{key}", tmp, "video/mp4", PREVIEW_CACHE, "inline")
                    except Exception as e:
                        log.warning("%s: %s%s left out for now (%s)", site, path, f["name"], e)
                        continue
                    finally:
                        if os.path.exists(tmp):
                            os.remove(tmp)
                used.add(key)
                item = {**item, "video": key}
            shown.append(item)
        folder["files"] = shown
    return used


def publish_website(site, websites, published, fb, storage, purger, state):
    """Put a website on R2 if anything changed. site: WEBSITE or MODELS. websites: [(hash, path,
    fingerprint)] of its portfolio shares with a page.md at the top. Without one (share deleted,
    FileBrowser unreachable) the last version stays up: a website shouldn't vanish because of a click
    in FileBrowser."""
    record = state.get(site, {})
    if not websites:
        if record:
            log.warning("%s: no portfolio share with a page.md found; the last version stays up", site)
        return
    websites = sorted(websites, key=lambda w: (w[1] != record.get("path"), w[1] or "", w[0]))
    share_hash, path, fp = websites[0]
    if len({w[1] for w in websites}) > 1:
        log.warning("%s: several folders have a page.md at the top; using %s", site, path)
    share = published.get(share_hash, {})
    if share.get("fingerprint") != fp:
        return  # its photos are still settling or being copied: next run

    today = dt.datetime.now(dt.timezone.utc).date()
    folders, photos, videos = read_website(fb, share_hash, share.get("previews", {}), today)
    if site == MODELS:
        import models_site  # from the project shp-models; here, so a problem in it can't stop the galleries
        folders, photos = models_site.finish(folders, photos)
        videos = {}
    old_shares = record.get("shares", [])
    shares = add_share_pictures(site, share_hash, folders, photos, fb, storage, old_shares)
    old_videos = record.get("videos", [])
    video_keys = add_videos(site, share_hash, folders, videos, fb, storage, old_videos)
    content = {"version": 1, "folders": folders, "previews": {"sizes": list(PREVIEW_SIZES), "files": photos}}
    body = json.dumps(content, separators=(",", ":"), ensure_ascii=False).encode()
    digest = hashlib.sha256(body).hexdigest()
    same_previews = record.get("previewVersion") == PREVIEW_VERSION
    if record.get("digest") == digest and same_previews:
        return

    # Its own copies, so the website's address doesn't give away the share link behind it.
    old = record.get("photos", {})
    todo = [p for p, modified in photos.items() if old.get(p) != modified or not same_previews]
    for p in todo:
        for size in PREVIEW_SIZES:
            storage.copy(preview_key(share_hash, size, p), preview_key(site, size, p))
        if p in old:
            purger.add(preview_urls(storage, site, p, old[p]))
    storage.put(f"{site}/site.json", body, "application/json; charset=utf-8", "no-cache")
    purger.add([storage.url(f"{site}/site.json")])
    gone = [p for p in old if p not in photos]  # only now: the new site.json no longer points at them
    storage.delete(preview_key(site, size, p) for p in gone for size in PREVIEW_SIZES)
    for p in gone:
        purger.add(preview_urls(storage, site, p, old[p]))
    old_keys = [f"{site}/{key}" for key in old_shares if key not in shares]
    old_keys += [f"{site}/{key}" for key in old_videos if key not in video_keys]
    storage.delete(old_keys)
    purger.add(storage.url(key) for key in old_keys)
    state[site] = {"path": path, "digest": digest, "photos": photos, "previewVersion": PREVIEW_VERSION,
                   "shares": sorted(shares), "videos": sorted(video_keys)}
    log.info("%s: updated (%d pages, %d photos, %d videos; %d copied, %d removed)", site,
             len(folders), len(photos) - len(video_keys), len(video_keys), len(todo), len(gone))


def folder_check(items):
    """A short fingerprint of one folder's own files, "<count>-<hash>", that the gallery can work out
    from the same listing (folderCheck in public/js/api.js; both must stay identical). Per file a
    32-bit FNV-1a of "name\nsize\nmodified" (UTF-8), added up, so the order doesn't matter."""
    total = 0
    for path, f in items:
        h = 0x811C9DC5
        for b in f"{path.rsplit('/', 1)[1]}\n{int(f.get('size') or 0)}\n{f.get('modified') or ''}".encode():
            h = ((h ^ b) * 0x01000193) & 0xFFFFFFFF
        total = (total + h) & 0xFFFFFFFF
    return f"{len(items)}-{total:08x}"


def zip_checks(files):
    """{folder: folder_check} for every folder with files of its own (= every folder with a zip)."""
    by_folder = {}
    for p in sorted(files):
        by_folder.setdefault(folder_of(p), []).append((p, files[p]))
    return {folder: folder_check(items) for folder, items in by_folder.items()}


def expiry_text(expire):
    if not expire:
        return "never"
    return dt.datetime.fromtimestamp(expire, dt.timezone.utc).strftime("%Y-%m-%d %H:%M UTC")


def fingerprint(files):
    h = hashlib.sha256()
    for p in sorted(files):
        f = files[p]
        h.update(f"{p}\0{f.get('size')}\0{f.get('modified')}\n".encode())
    return h.hexdigest()


def run_once(s, dry):
    state = load_state(s.state_file)
    published = state.setdefault("shares", {})
    fb = FileBrowser(s)
    storage = Storage(s, dry)
    purger = Purger(s, state, dry)
    now = dt.datetime.now(dt.timezone.utc)

    # Pass 1: decide what stays on R2 and what needs copying (listings only, quick).
    keep, todo, refresh, websites = set(), [], [], {WEBSITE: [], MODELS: []}
    for share in fb.shares():
        h = share.get("hash")
        if not h:
            continue
        why_not = eligible(share, now)
        if why_not:
            continue
        try:
            files, folder_times = fb.walk(h, covers=is_portfolio(share))
        except urllib.error.HTTPError as e:
            log.warning("%s: can't read the share (%s), skipping this run", h, e.code)
            if h in published:
                keep.add(h)  # a hiccup is no reason to unpublish
            continue
        if files is None:
            continue  # single-file share: nothing to publish
        if not files:
            continue  # empty folder: nothing to show yet
        if is_portfolio(share) and any(p.lower() == "/page.md" for p in files):
            folder = (share.get("path") or "").rstrip("/").rsplit("/", 1)[-1]
            websites[MODELS if folder == MODELS_FOLDER else WEBSITE].append((h, share.get("path"), fingerprint(files)))
        # A share already on R2 whose files changed waits until the folder has been quiet for
        # SETTLE_MINUTES (newest file date or folder created/modified time), so an export into a live
        # gallery isn't copied halfway. A new link goes straight away: it's made after the export.
        stamps = [f.get("modified") for f in files.values()] + folder_times
        times = [t for t in map(parse_time, stamps) if t]
        newest = max(times) if times else None
        settle = PORTFOLIO_SETTLE_SECONDS if is_portfolio(share) else s.settle_minutes * 60
        if h in published and newest and now - newest < dt.timedelta(seconds=settle):
            if published[h].get("fingerprint") != fingerprint(files):
                log.info("%s: latest change is only %d min old, waiting for the folder to settle",
                         h, (now - newest).total_seconds() // 60)
                keep.add(h)
                continue

        keep.add(h)
        fp = fingerprint(files)
        record = published.get(h, {})
        expire = int(share.get("expire") or 0)
        portfolio = is_portfolio(share)
        checks = zip_checks(files) if s.zips and not portfolio else {}
        if (record.get("fingerprint") != fp or zips_out_of_date(record, s, portfolio)
                or record.get("previewVersion") != PREVIEW_VERSION):
            todo.append((h, share.get("path"), expire, checks, files, fp, portfolio))
        elif (record.get("expire") != expire or record.get("zipChecks", {}) != checks
              or (not portfolio and taken_todo(files, record))):
            refresh.append((h, expire, checks, {} if portfolio else files))

    # Pass 2: removals first, so a deleted share or one that got a password leaves R2 right away,
    # not after a long upload of another share.
    removed = [h for h in published if h not in keep]
    for h in removed:
        unpublish(h, storage, purger, published.pop(h), "no longer eligible")
        save_state(s.state_file, state, dry)
    purger.flush()
    save_state(s.state_file, state, dry)

    # Files unchanged, but the expiry changed (or the manifest predates zipChecks or the dates taken):
    # rewrite the manifest only (quick, before the long copies).
    for h, expire, checks, files in refresh:
        record = published[h]
        taken = read_taken(h, files, fb, record, s)
        if (record.get("expire"), record.get("zipChecks", {}), record.get("taken", {})) == (expire, checks, taken):
            continue  # only dates that still can't be read
        record["publishedAt"] = write_manifest(h, storage, purger, record.get("previews", {}),
                                               record.get("zips") if record.get("zipsComplete") else None,
                                               expire, checks, taken)
        if record.get("expire") != expire:
            log.info("%s: expiry now %s", h, expiry_text(expire))
        else:
            log.info("%s: manifest updated", h)
        record["expire"], record["zipChecks"], record["taken"] = expire, checks, taken
        save_state(s.state_file, state, dry)

    # Pass 3: copy what's new or changed. Portfolios and the website first: they're small, and shouldn't
    # wait for a whole shoot.
    def update_website():
        for site, found in websites.items():
            try:
                publish_website(site, found, published, fb, storage, purger, state)
            except Exception as e:  # must never hold up the clients' galleries
                log.warning("%s: not updated (%s); trying again next run", site, e)
        purger.flush()
        save_state(s.state_file, state, dry)

    todo.sort(key=lambda item: not item[-1])
    website_done = False
    for h, path, expire, checks, files, fp, portfolio in todo:
        if not portfolio and not website_done:
            update_website()
            website_done = True
        log.info("%s: publishing %s%s (%d files)", h, path, " as portfolio" if portfolio else "", len(files))
        share_name = (path or "").rstrip("/").rsplit("/", 1)[-1] or "Gallery"
        new = publish_share(h, share_name, expire, checks, files, fb, storage, purger, published.get(h, {}), s, dry,
                            portfolio)
        new["fingerprint"] = fp
        new["path"] = path
        published[h] = new
        save_state(s.state_file, state, dry)
    if not website_done:
        update_website()
    purger.flush()
    save_state(s.state_file, state, dry)
    # One line per run, so a quiet log still shows the job is alive.
    log.info("run done: %d shares on R2, %d published, %d removed", len(published), len(todo), len(removed))


# ---- State ------------------------------------------------------------------------------------

def load_state(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return {}


def save_state(path, state, dry):
    if dry:
        return
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, indent=1)
    os.replace(tmp, path)  # never a half-written state file


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--loop", action="store_true", help="keep running, every INTERVAL_SECONDS")
    ap.add_argument("--dry-run", action="store_true", help="read everything, write nothing")
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", datefmt="%Y-%m-%d %H:%M:%S")
    s = Settings()
    while True:
        try:
            run_once(s, args.dry_run)
        except Exception:
            log.exception("run failed; trying again next time")
            if not args.loop:
                sys.exit(1)
        if not args.loop:
            break
        time.sleep(s.interval)


if __name__ == "__main__":
    main()
