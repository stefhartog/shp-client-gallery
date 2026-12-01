#!/usr/bin/env python3
"""SHP publisher: copies recent FileBrowser shares' previews to Cloudflare R2 (phase 1).

What it does, every run (see R2-DELIVERY-PLAN.md, section 3):
  1. Lists FileBrowser's shares (API token, read only).
  2. Picks the eligible ones: folder shares with no password, downloads allowed, not expired,
     FileBrowser's own random hash (no custom alias), and recent (latest activity, i.e. newest
     file date or folder created/modified time, within PUBLISH_MAX_AGE_DAYS). Shares still being
     exported (latest activity < SETTLE_MINUTES ago) wait.
  3. Reads each share through FileBrowser's public share API (the same listing the gallery sees,
     so hidden files like .cover.json are left out and the "modified" values match exactly).
  4. Copies FileBrowser's large (640 px) and xlarge (1024 px) preview of every photo and video to
     R2, only for files that are new or changed, and deletes previews of files that are gone.
  5. Writes <hash>/manifest.json last: its presence tells the gallery the previews are ready.
  6. Unpublishes shares that are no longer eligible (manifest first, then the rest), and purges
     every deleted or replaced URL from Cloudflare's cache.

Zips (phase 2) will be added to the same run and manifest.

Run once:        python publish.py
Run forever:     python publish.py --loop          (every INTERVAL_SECONDS)
Try it safely:   python publish.py --dry-run       (reads everything, writes nothing)

Configuration comes from environment variables only; nothing secret is stored in this file.
"""

import argparse
import concurrent.futures
import datetime as dt
import hashlib
import json
import logging
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

log = logging.getLogger("publisher")

PREVIEW_SIZES = ("large", "xlarge")  # 640 px grid, 1024 px lightbox (docs/API.md)
MANIFEST_VERSION = 1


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
        self.max_age_days = float(env("PUBLISH_MAX_AGE_DAYS", "30"))
        self.settle_minutes = float(env("SETTLE_MINUTES", "10"))
        self.interval = int(env("INTERVAL_SECONDS", "300"))
        self.parallel = int(env("PARALLEL_UPLOADS", "4"))
        self.state_file = env("STATE_FILE", "/data/state.json")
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
    """What the gallery shows (views.js mediaKind): photos with a preview, and videos."""
    if f.get("hidden"):
        return False
    t = f.get("type") or ""
    return (t.startswith("image/") and f.get("hasPreview")) or t.startswith("video/")


# ---- FileBrowser -----------------------------------------------------------------------------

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

    def walk(self, share_hash):
        """All files of a folder share as {path: file}, through the public listing, plus the
        folders' own created/modified times. (None, None) if it's a single-file share.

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


def preview_urls(storage, share_hash, path, modified):
    """The URLs the gallery uses for a file's previews (with ?v=), to purge when it changes."""
    v = version_of(modified)
    return [f"{storage.s.public_base}/{share_hash}/previews/{size}{quote_path(path)}.jpg" + (f"?v={v}" if v else "")
            for size in PREVIEW_SIZES]


def eligible(share, now):
    """Why a share isn't published, or None if it may be."""
    if share.get("hasPassword"):
        return "has a password"
    if share.get("disableDownload"):
        return "downloads off"
    if share.get("customHash"):
        return "custom alias"
    if share.get("expire") and share["expire"] <= now.timestamp():
        return "expired"
    if share.get("pathExists") is False:
        return "folder missing"
    return None


def publish_share(share_hash, files, fb, storage, purger, record, dry):
    """Copy new/changed previews, remove gone ones, write the manifest. Returns the new record."""
    media = {p: f for p, f in files.items() if is_media(f)}
    done = dict(record.get("previews", {}))  # path -> modified already on R2

    todo = [(p, f) for p, f in media.items() if done.get(p) != f.get("modified")]
    gone = [p for p in done if p not in media]

    def copy(item):
        path, f = item
        try:
            for size in PREVIEW_SIZES:
                body = fb.preview(share_hash, path, size)
                storage.put(preview_key(share_hash, size, path), body, "image/jpeg", "public, max-age=86400")
        except urllib.error.URLError as e:
            # FileBrowser couldn't make this preview: leave it out of the manifest (the gallery
            # then uses FileBrowser for it) and try again next run.
            log.warning("%s: no preview for %s (%s)", share_hash, path, getattr(e, "code", e))
            return path, None
        return path, f.get("modified")

    if todo:
        log.info("%s: copying previews of %d files", share_hash, len(todo))
    started = last_report = time.monotonic()
    copied = failed = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=storage.s.parallel) as pool:
        for path, modified in pool.map(copy, todo):
            if time.monotonic() - last_report >= 60:  # progress about once a minute
                last_report = time.monotonic()
                log.info("%s: %d of %d files copied", share_hash, copied + failed, len(todo))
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

    manifest = {
        "version": MANIFEST_VERSION,
        "hash": share_hash,
        "publishedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "base": f"{storage.s.public_base}/{share_hash}/",
        "previews": {"sizes": list(PREVIEW_SIZES), "files": done},
    }
    storage.put(f"{share_hash}/manifest.json", json.dumps(manifest, separators=(",", ":")).encode(),
                "application/json", "no-cache")
    purger.add([storage.url(f"{share_hash}/manifest.json")])
    took = int(time.monotonic() - started)
    log.info("%s: done, %d files copied%s in %d:%02d; %d files on R2", share_hash, copied,
             f" ({failed} without preview, retried next run)" if failed else "", took // 60, took % 60, len(done))
    return {"previews": done, "fingerprint": record.get("fingerprint"), "publishedAt": manifest["publishedAt"]}


def unpublish(share_hash, storage, purger, record, reason):
    log.info("%s: unpublishing (%s)", share_hash, reason)
    manifest = f"{share_hash}/manifest.json"
    storage.delete([manifest])  # first: the gallery falls back to FileBrowser straight away
    storage.delete(k for k in storage.keys_under(f"{share_hash}/") if k != manifest)
    purger.add([storage.url(manifest)])
    for p, modified in record.get("previews", {}).items():
        purger.add(preview_urls(storage, share_hash, p, modified))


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
    keep, todo = set(), []
    for share in fb.shares():
        h = share.get("hash")
        if not h:
            continue
        why_not = eligible(share, now)
        if why_not:
            continue
        try:
            files, folder_times = fb.walk(h)
        except urllib.error.HTTPError as e:
            log.warning("%s: can't read the share (%s), skipping this run", h, e.code)
            if h in published:
                keep.add(h)  # a hiccup is no reason to unpublish
            continue
        if files is None:
            continue  # single-file share: nothing to publish
        # Latest activity: the newest file date or folder created/modified time.
        stamps = [f.get("modified") for f in files.values()] + folder_times
        times = [t for t in map(parse_time, stamps) if t]
        if not files or not times:
            continue
        newest = max(times)
        if now - newest > dt.timedelta(days=s.max_age_days):
            continue  # an older gallery: stays on FileBrowser
        if now - newest < dt.timedelta(minutes=s.settle_minutes):
            log.info("%s: latest change is only %d min old, waiting for the export to settle",
                     h, (now - newest).total_seconds() // 60)
            if h in published:
                keep.add(h)
            continue

        keep.add(h)
        fp = fingerprint(files)
        record = published.get(h, {})
        if record.get("fingerprint") != fp:
            todo.append((h, share.get("path"), files, fp))

    # Pass 2: removals first, so a deleted share or one that got a password leaves R2 right away,
    # not after a long upload of another share.
    removed = [h for h in published if h not in keep]
    for h in removed:
        unpublish(h, storage, purger, published.pop(h), "no longer eligible")
        save_state(s.state_file, state, dry)
    purger.flush()
    save_state(s.state_file, state, dry)

    # Pass 3: copy what's new or changed.
    for h, path, files, fp in todo:
        log.info("%s: publishing %s (%d files)", h, path, len(files))
        new = publish_share(h, files, fb, storage, purger, published.get(h, {}), dry)
        new["fingerprint"] = fp
        new["path"] = path
        published[h] = new
        save_state(s.state_file, state, dry)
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
