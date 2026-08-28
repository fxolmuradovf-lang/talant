#!/usr/bin/env python3
"""
Talantlar bazasi - source updater.

Reads "Baza yangi struktura.xlsx" and every .doc/.docx/image in folder Q, then
pushes the result to the website. Run it as often as you like: manual edits made
in the browser (Talant text, hand-uploaded photos) are stored separately on the
server and are never overwritten by this script.

    python update.py                 # normal run
    python update.py --dry-run       # build everything locally, upload nothing
    python update.py --limit 25      # only the first 25 people (for testing)
    python update.py --only "Али"    # only people whose name contains this
    python update.py --no-photos     # refresh text columns only, keep photos
    python update.py --force-photos  # re-extract and re-upload every photo
"""

from __future__ import annotations

import argparse
import concurrent.futures as futures
import csv
import datetime as dt
import difflib
import hashlib
import json
import os
import re
import sys
import time
import unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

# Cyrillic output must survive a redirect to a file or a pipe on Windows,
# where Python otherwise falls back to the ANSI code page.
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

try:
    import requests
    from openpyxl import load_workbook
    from openpyxl.utils import column_index_from_string
except ImportError as exc:  # pragma: no cover
    print(f"[!] Керакли кутубхона йўқ: {exc}")
    print("    Ўрнатиш:  pip install -r requirements.txt")
    sys.exit(2)

import imgextract

CONFIG_PATH = os.path.join(HERE, "config.json")
CACHE_DIR = os.path.join(HERE, "_cache")
OUT_DIR = os.path.join(HERE, "_out")

DEFAULTS = {
    "site_url": "",
    "admin_token": "",
    "q_folder": "",
    "xlsx_name": "Baza yangi struktura.xlsx",
    "sheet": "",
    "header_row": 1,
    "columns": {"name": "P", "dob": "AR", "education": "U", "position": ["C", "D", "E"]},
    "id_column": "",
    "recursive": True,
    "prefer_extensions": [".jpg", ".jpeg", ".png", ".webp", ".docx", ".doc", ".rtf", ".odt", ".pdf"],
    "min_photo_px": 120,
    "photo_max_edge": 1000,
    "photo_quality": 85,
    "thumb_max_edge": 320,
    "thumb_quality": 78,
    "fuzzy_cutoff": 0.88,
    "upload_workers": 6,
    "soffice_path": "",
    "request_timeout": 120,
}


# ------------------------------------------------------------------- config

def load_config() -> dict:
    if not os.path.isfile(CONFIG_PATH):
        example = os.path.join(HERE, "config.example.json")
        print("[!] config.json топилмади.")
        if os.path.isfile(example):
            print(f"    {example} файлини config.json деб нусхалаб, тўлдиринг.")
        sys.exit(2)
    with open(CONFIG_PATH, "r", encoding="utf-8-sig") as fh:
        raw = json.load(fh)
    cfg = {**DEFAULTS, **raw}
    cfg["columns"] = {**DEFAULTS["columns"], **raw.get("columns", {})}
    if not cfg["q_folder"]:
        sys.exit("[!] config.json ичида q_folder кўрсатилмаган.")
    cfg["q_folder"] = os.path.abspath(os.path.expanduser(cfg["q_folder"]))
    if not os.path.isdir(cfg["q_folder"]):
        sys.exit(f"[!] Q папкаси топилмади: {cfg['q_folder']}")
    cfg["site_url"] = cfg["site_url"].rstrip("/")
    return cfg


# -------------------------------------------------------- name normalisation

_CYR2LAT = {
    "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "yo", "ж": "j",
    "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o",
    "п": "p", "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f", "х": "x", "ц": "ts",
    "ч": "ch", "ш": "sh", "щ": "sh", "ъ": "", "ы": "i", "ь": "", "э": "e", "ю": "yu",
    "я": "ya", "ў": "o", "қ": "q", "ғ": "g", "ҳ": "h", "і": "i", "ї": "i", "є": "e",
}


def _basic(text: str) -> str:
    text = unicodedata.normalize("NFKC", str(text or "")).lower()
    text = text.replace("ʻ", "'").replace("‘", "'").replace("’", "'").replace("`", "'")
    text = re.sub(r"[^\w'\s-]+", " ", text, flags=re.UNICODE)
    return re.sub(r"\s+", " ", text).strip()


def key_exact(text: str) -> str:
    return _basic(text)


def key_letters(text: str) -> str:
    return re.sub(r"[^0-9a-zЀ-ӿ]+", "", _basic(text))


def key_translit(text: str) -> str:
    """Script-agnostic key: Cyrillic and Latin spellings collapse to the same."""
    out = []
    for ch in _basic(text):
        out.append(_CYR2LAT.get(ch, ch))
    s = "".join(out)
    s = s.replace("'", "")
    s = s.replace("ch", "c").replace("sh", "s").replace("ts", "s")
    s = s.replace("yo", "o").replace("yu", "u").replace("ya", "a")
    s = s.replace("x", "h").replace("q", "k").replace("w", "v")
    s = re.sub(r"[^0-9a-z]+", "", s)
    s = re.sub(r"(.)\1+", r"\1", s)
    return s


def key_sorted(text: str) -> str:
    words = [key_translit(w) for w in _basic(text).split()]
    return " ".join(sorted(w for w in words if w))


def make_id(seed: str) -> str:
    return hashlib.sha1(seed.encode("utf-8")).hexdigest()[:12]


# ------------------------------------------------------------------- excel

def fmt(value) -> str:
    if value is None:
        return ""
    if isinstance(value, (dt.datetime, dt.date)):
        return value.strftime("%d.%m.%Y")
    if isinstance(value, float):
        return str(int(value)) if value.is_integer() else str(value)
    return str(value).strip()


def read_people(cfg: dict) -> list[dict]:
    path = os.path.join(cfg["q_folder"], cfg["xlsx_name"])
    if not os.path.isfile(path):
        matches = [f for f in os.listdir(cfg["q_folder"]) if f.lower().endswith((".xlsx", ".xlsm"))]
        hint = f"  Топилганлар: {', '.join(matches)}" if matches else ""
        sys.exit(f"[!] Excel файли топилмади: {path}\n{hint}")

    wb = load_workbook(path, read_only=True, data_only=True)
    ws = wb[cfg["sheet"]] if cfg["sheet"] else wb.worksheets[0]
    print(f"[i] Excel: {cfg['xlsx_name']} / варақ «{ws.title}»")

    cols = cfg["columns"]
    pos_cols = cols["position"] if isinstance(cols["position"], list) else [cols["position"]]
    idx = {
        "name": column_index_from_string(cols["name"]) - 1,
        "dob": column_index_from_string(cols["dob"]) - 1,
        "education": column_index_from_string(cols["education"]) - 1,
    }
    pos_idx = [column_index_from_string(c) - 1 for c in pos_cols]
    id_idx = column_index_from_string(cfg["id_column"]) - 1 if cfg["id_column"] else None
    need = max([*idx.values(), *pos_idx, id_idx or 0]) + 1

    people: list[dict] = []
    used_ids: dict[str, int] = {}
    dupes: list[tuple[str, int]] = []
    header_row = int(cfg["header_row"])

    for r, row in enumerate(ws.iter_rows(values_only=True), start=1):
        if r <= header_row:
            continue
        if row is None or len(row) < need:
            row = tuple(list(row or ()) + [None] * (need - len(row or ())))
        name = fmt(row[idx["name"]])
        if not name or name.lower() in {"none", "-", "—"}:
            continue
        position = " ".join(p for p in (fmt(row[i]) for i in pos_idx) if p)
        dob = fmt(row[idx["dob"]])
        seed = fmt(row[id_idx]) if id_idx is not None and fmt(row[id_idx]) else key_translit(name)
        base_id = make_id(seed or f"row-{r}")
        n = used_ids.get(base_id, 0) + 1
        used_ids[base_id] = n
        if n == 1:
            pid = base_id
        else:
            # Two people share a name. Disambiguate with birth date + position
            # rather than row order, so deleting or inserting a row elsewhere
            # does not move someone's Talant text onto a namesake.
            pid = f"{base_id}-{make_id(seed + '|' + dob + '|' + position)[:6]}"
            dupes.append((name, r))
        people.append(
            {
                "id": pid,
                "row": r,
                "name": name,
                "dob": dob,
                "education": fmt(row[idx["education"]]),
                "position": position,
            }
        )
    wb.close()
    if dupes:
        print(f"[!] {len(dupes)} та такрорланувчи Ф.И.О топилди, масалан: "
              f"{', '.join(f'{n} (қатор {r})' for n, r in dupes[:3])}")
        print("    Бундай ҳолларда config.json ичида id_column (табель рақами) кўрсатилгани маъқул.")
    return people


# ------------------------------------------------------------- file matching

def index_files(cfg: dict) -> dict:
    root = cfg["q_folder"]
    prefer = [e.lower() for e in cfg["prefer_extensions"]]
    xlsx_lower = cfg["xlsx_name"].lower()

    by_exact: dict[str, list[str]] = {}
    by_letters: dict[str, list[str]] = {}
    by_translit: dict[str, list[str]] = {}
    by_sorted: dict[str, list[str]] = {}
    total = 0

    walker = os.walk(root) if cfg["recursive"] else [(root, [], os.listdir(root))]
    for dirpath, dirnames, filenames in walker:
        dirnames[:] = [d for d in dirnames if not d.startswith(("_", "."))]
        for fn in filenames:
            if fn.startswith("~$") or fn.lower() == xlsx_lower:
                continue
            ext = os.path.splitext(fn)[1].lower()
            if ext not in imgextract.SUPPORTED_EXTS:
                continue
            full = os.path.join(dirpath, fn)
            stem = os.path.splitext(fn)[0]
            total += 1
            for bucket, key in (
                (by_exact, key_exact(stem)),
                (by_letters, key_letters(stem)),
                (by_translit, key_translit(stem)),
                (by_sorted, key_sorted(stem)),
            ):
                if key:
                    bucket.setdefault(key, []).append(full)

    def rank(path: str) -> tuple:
        ext = os.path.splitext(path)[1].lower()
        try:
            pri = prefer.index(ext)
        except ValueError:
            pri = len(prefer)
        try:
            size = -os.path.getsize(path)
        except OSError:
            size = 0
        return (pri, size, path.lower())

    for bucket in (by_exact, by_letters, by_translit, by_sorted):
        for key in bucket:
            bucket[key].sort(key=rank)

    return {
        "exact": by_exact,
        "letters": by_letters,
        "translit": by_translit,
        "sorted": by_sorted,
        "total": total,
        "translit_keys": list(by_translit.keys()),
    }


MATCH_LEVELS = (
    ("exact", "аниқ", key_exact),
    ("letters", "ҳарфлар", key_letters),
    ("translit", "транслит", key_translit),
    ("sorted", "сўзлар", key_sorted),
)


def match_file(name: str, index: dict, cutoff: float) -> tuple[str | None, str]:
    """Ladder of increasingly forgiving name matches, fuzzy as the last resort."""
    for bucket, label, keyfn in MATCH_LEVELS:
        key = keyfn(name)
        hits = index[bucket].get(key) if key else None
        if hits:
            extra = f" ({len(hits)} та мос, биринчиси олинди)" if len(hits) > 1 else ""
            return hits[0], label + extra
    key = key_translit(name)
    if key and index["translit_keys"]:
        close = difflib.get_close_matches(key, index["translit_keys"], n=2, cutoff=cutoff)
        if close:
            best = index["translit"][close[0]][0]
            ratio = difflib.SequenceMatcher(None, key, close[0]).ratio()
            return best, f"тахминий {ratio:.0%}"
    return None, "топилмади"


# ------------------------------------------------------------------ photos

def cache_paths(digest: str) -> tuple[str, str]:
    sub = os.path.join(CACHE_DIR, digest[:2])
    os.makedirs(sub, exist_ok=True)
    return os.path.join(sub, f"{digest}.jpg"), os.path.join(sub, f"{digest}.t.jpg")


def build_photo(cfg: dict, path: str) -> tuple[str, bytes, bytes, str] | None:
    """Extract, compress and cache. Returns (hash, full_jpeg, thumb_jpeg, note)."""
    got = imgextract.extract(path, cfg["min_photo_px"], cfg["soffice_path"] or None)
    if not got:
        return None
    digest = hashlib.sha256(got.raw).hexdigest()[:32]
    full_p, thumb_p = cache_paths(digest)
    if os.path.isfile(full_p) and os.path.isfile(thumb_p):
        with open(full_p, "rb") as f1, open(thumb_p, "rb") as f2:
            return digest, f1.read(), f2.read(), got.origin + " (кеш)"
    full = imgextract.to_jpeg(got.image, cfg["photo_max_edge"], cfg["photo_quality"])
    thumb = imgextract.to_jpeg(got.image, cfg["thumb_max_edge"], cfg["thumb_quality"])
    with open(full_p, "wb") as f1, open(thumb_p, "wb") as f2:
        f1.write(full)
        f2.write(thumb)
    return digest, full, thumb, got.origin


# ------------------------------------------------------------------ network

class Site:
    def __init__(self, cfg: dict):
        self.base = cfg["site_url"]
        self.timeout = cfg["request_timeout"]
        self.s = requests.Session()
        self.s.headers["Authorization"] = f"Bearer {cfg['admin_token']}"
        adapter = requests.adapters.HTTPAdapter(
            max_retries=requests.adapters.Retry(
                total=4, backoff_factor=1.5, status_forcelist=[429, 500, 502, 503, 504],
                allowed_methods=frozenset(["GET", "POST"]),
            ),
            pool_maxsize=32,
        )
        self.s.mount("https://", adapter)
        self.s.mount("http://", adapter)

    def ping(self) -> dict:
        r = self.s.get(f"{self.base}/api/admin/ping", timeout=30)
        if r.status_code == 401:
            sys.exit("[!] ADMIN_TOKEN тўғри келмади. Vercel’даги қиймат билан солиштиринг.")
        r.raise_for_status()
        return r.json()

    def manifest(self) -> dict:
        r = self.s.get(f"{self.base}/api/admin/manifest", timeout=60)
        r.raise_for_status()
        return r.json()

    def upload(self, pid: str, kind: str, data: bytes) -> str:
        files = {"file": (f"{pid}-{kind}.jpg", data, "image/jpeg")}
        r = self.s.post(
            f"{self.base}/api/admin/photo",
            data={"id": pid, "kind": kind},
            files=files,
            timeout=self.timeout,
        )
        r.raise_for_status()
        body = r.json()
        if not body.get("ok"):
            raise RuntimeError(body.get("error", "upload failed"))
        return body["url"]

    def sync(self, rows: list[dict], allow_shrink: bool = False) -> dict:
        chunk_size = 400
        chunks = [rows[i : i + chunk_size] for i in range(0, len(rows), chunk_size)] or [[]]
        sync_id = hashlib.sha1(f"{time.time()}".encode()).hexdigest()[:12]
        result: dict = {}
        for i, chunk in enumerate(chunks):
            payload = {
                "rows": chunk,
                "syncId": sync_id,
                "chunkIndex": i,
                "chunkCount": len(chunks),
                "allowShrink": allow_shrink,
            }
            r = self.s.post(f"{self.base}/api/admin/sync", json=payload, timeout=self.timeout)
            if r.status_code == 409:
                raise RuntimeError(r.json().get("error", "sync rejected"))
            r.raise_for_status()
            result = r.json()
            if not result.get("ok"):
                raise RuntimeError(result.get("error", "sync failed"))
            if len(chunks) > 1:
                print(f"    юборилди {i + 1}/{len(chunks)}")
        return result


# --------------------------------------------------------------------- main

def main() -> int:
    ap = argparse.ArgumentParser(description="Сайт маълумотларини янгилаш")
    ap.add_argument("--dry-run", action="store_true", help="ҳеч нарса юкланмайди, фақат текширув")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--only", default="")
    ap.add_argument("--no-photos", action="store_true", help="матн устунларини янгилаш, расмларга тегмаслик")
    ap.add_argument("--force-photos", action="store_true", help="ҳамма расмни қайта чиқариб юклаш")
    ap.add_argument("--allow-partial", action="store_true",
                    help="--limit/--only билан ҳам сайтга юбориш (жадвал қисқаради!)")
    ap.add_argument("--allow-shrink", action="store_true",
                    help="қаторлар сони кескин камайганда ҳам юборишга рухсат")
    args = ap.parse_args()

    # A sync replaces the whole table. Filtered runs are for inspection, so
    # they must not silently shrink the live site.
    if (args.limit or args.only) and not args.dry_run and not args.allow_partial:
        sys.exit(
            "[!] --limit ва --only фақат текшириш учун.\n"
            "    Сайтга юбормаслик учун --dry-run қўшинг,\n"
            "    ёки жадвални атайлаб қисқартирмоқчи бўлсангиз --allow-partial қўшинг."
        )

    cfg = load_config()
    os.makedirs(CACHE_DIR, exist_ok=True)
    os.makedirs(OUT_DIR, exist_ok=True)

    site = None
    manifest = {"photos": {}}
    if not args.dry_run:
        if not cfg["site_url"] or not cfg["admin_token"]:
            sys.exit("[!] config.json ичида site_url ва admin_token тўлдирилиши керак.")
        site = Site(cfg)
        info = site.ping()
        print(f"[i] Сайт: {cfg['site_url']}  (Blob: {'бор' if info.get('blob') else 'ЙЎҚ'}, "
              f"KV: {'бор' if info.get('redis') else 'йўқ - Blob’да сақланади'})")
        if not info.get("blob"):
            print("[!] Diqqat: BLOB_READ_WRITE_TOKEN йўқ, расмлар сақланмайди.")
        manifest = site.manifest()
        print(f"[i] Сайтдаги ҳозирги ҳолат: {manifest.get('count', 0)} қатор")

    people = read_people(cfg)
    print(f"[i] Excel’дан {len(people)} киши ўқилди")
    if args.only:
        needle = key_translit(args.only)
        people = [p for p in people if needle in key_translit(p["name"])]
        print(f"[i] --only фильтри: {len(people)} киши")
    if args.limit:
        people = people[: args.limit]

    index = index_files(cfg)
    print(f"[i] Q папкасида {index['total']} мос файл индексланди")
    if imgextract.find_soffice(cfg["soffice_path"] or None):
        print("[i] LibreOffice топилди - .doc файллар тўлиқ ўқилади")
    else:
        print("[i] LibreOffice топилмади - .doc файлларда содда усул ишлатилади "
              "(EMF/WMF расмлар ўтказилиб кетилади)")

    known = manifest.get("photos", {})
    stats = {"photo_doc": 0, "photo_cached": 0, "no_file": 0, "no_image": 0, "placeholder": 0, "errors": 0}
    report_rows: list[dict] = []
    to_upload: list[tuple[dict, bytes, bytes]] = []
    rows: list[dict] = []

    for n, person in enumerate(people, 1):
        if n % 50 == 0 or n == len(people):
            print(f"    ишланмоқда {n}/{len(people)}")
        path, how = match_file(person["name"], index, cfg["fuzzy_cutoff"])
        row = {
            "id": person["id"],
            "name": person["name"],
            "dob": person["dob"],
            "education": person["education"],
            "position": person["position"],
            "photoUrl": None,
            "photoThumbUrl": None,
            "photoHash": None,
            "photoSource": "",
        }
        status = ""

        if args.no_photos:
            prev = known.get(person["id"])
            if prev:
                row.update(photoUrl=prev.get("url"), photoThumbUrl=prev.get("thumb"), photoHash=prev.get("hash"))
            status = "расм ўзгартирилмади"
        elif not path:
            stats["no_file"] += 1
            stats["placeholder"] += 1
            status = "файл топилмади → намунавий расм"
        else:
            try:
                built = build_photo(cfg, path)
            except Exception as exc:
                built = None
                stats["errors"] += 1
                status = f"хато: {exc}"
            if not built:
                stats["no_image"] += 1
                stats["placeholder"] += 1
                status = status or "файлда расм топилмади → намунавий расм"
                row["photoSource"] = os.path.relpath(path, cfg["q_folder"])
            else:
                digest, full, thumb, note = built
                row["photoHash"] = digest
                row["photoSource"] = f"{os.path.relpath(path, cfg['q_folder'])} [{note}]"
                prev = known.get(person["id"])
                if prev and prev.get("hash") == digest and prev.get("url") and not args.force_photos:
                    row["photoUrl"] = prev["url"]
                    row["photoThumbUrl"] = prev.get("thumb") or prev["url"]
                    stats["photo_cached"] += 1
                    status = "расм ўзгармаган"
                else:
                    to_upload.append((row, full, thumb))
                    stats["photo_doc"] += 1
                    status = "расм юкланади"
                if args.dry_run:
                    safe = re.sub(r"[^\w-]+", "_", person["name"], flags=re.UNICODE)[:60]
                    with open(os.path.join(OUT_DIR, f"{safe}-{person['id']}.jpg"), "wb") as fh:
                        fh.write(full)

        rows.append(row)
        report_rows.append(
            {
                "excel_row": person["row"],
                "id": person["id"],
                "name": person["name"],
                "dob": person["dob"],
                "position": person["position"][:120],
                "match": how,
                "file": os.path.relpath(path, cfg["q_folder"]) if path else "",
                "status": status,
            }
        )

    # ---- upload photos
    if to_upload and not args.dry_run:
        print(f"[i] {len(to_upload)} та расм юкланмоқда…")
        done = 0

        def send(item):
            row, full, thumb = item
            url = site.upload(row["id"], "doc", full)
            turl = site.upload(row["id"], "docthumb", thumb)
            return row, url, turl

        with futures.ThreadPoolExecutor(max_workers=max(1, int(cfg["upload_workers"]))) as pool:
            for fut in futures.as_completed([pool.submit(send, it) for it in to_upload]):
                try:
                    row, url, turl = fut.result()
                    row["photoUrl"] = url
                    row["photoThumbUrl"] = turl
                except Exception as exc:
                    stats["errors"] += 1
                    print(f"    [!] расм юкланмади: {exc}")
                done += 1
                if done % 25 == 0 or done == len(to_upload):
                    print(f"    юкланди {done}/{len(to_upload)}")

    # ---- push rows
    if args.dry_run:
        with open(os.path.join(OUT_DIR, "preview.json"), "w", encoding="utf-8") as fh:
            json.dump({"rows": rows}, fh, ensure_ascii=False, indent=1)
        print(f"[i] --dry-run: натижа {os.path.join(OUT_DIR, 'preview.json')} га ёзилди")
    else:
        if not rows:
            sys.exit("[!] Ҳеч қандай қатор ўқилмади — сайт ўзгартирилмади. "
                     "config.json ичидаги header_row ва columns.name ни текширинг.")
        print("[i] Жадвал сайтга юборилмоқда…")
        try:
            result = site.sync(rows, allow_shrink=args.allow_shrink)
        except RuntimeError as exc:
            sys.exit(f"[!] {exc}")
        print(f"[✓] Сайт янгиланди: {result.get('count')} қатор")
        if result.get("orphanOverrides"):
            print(f"    [i] {result['orphanOverrides']} та қўлда таҳрир Excel’да топилмади "
                  f"(исм ўзгарган бўлиши мумкин). Матн ўчирилмади.")

    # ---- report
    report_path = os.path.join(OUT_DIR, "report.csv")
    with open(report_path, "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=list(report_rows[0].keys()) if report_rows else ["name"])
        w.writeheader()
        w.writerows(report_rows)

    print("")
    print("  ── Хулоса ─────────────────────────────")
    print(f"   Жами киши            : {len(rows)}")
    print(f"   Янги/ўзгарган расм   : {stats['photo_doc']}")
    print(f"   Расм ўзгармаган      : {stats['photo_cached']}")
    print(f"   Файл топилмади       : {stats['no_file']}")
    print(f"   Файлда расм йўқ      : {stats['no_image']}")
    print(f"   Намунавий расм билан : {stats['placeholder']}")
    print(f"   Хатолар              : {stats['errors']}")
    print(f"   Батафсил ҳисобот     : {report_path}")
    print("")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("\n[!] Тўхтатилди.")
        sys.exit(130)
