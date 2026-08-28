"""
Pull a person's photo out of whatever file the Q folder happens to hold.

Handles, in order of preference:
  * a plain image file (.jpg .jpeg .png .webp .bmp .gif .tif .tiff .heic ...)
  * .docx / .docm / .dotx / .dotm  - real first-image-in-document-order
  * .odt                          - first picture
  * .rtf                          - first \\pict group (hex or binary)
  * .doc (old binary Word)        - LibreOffice conversion, else raw byte scan
  * .pdf                          - first embedded image (needs pymupdf, optional)

Anything Pillow cannot open (EMF / WMF vector clips, mostly) is handed to
LibreOffice for a PNG conversion, and only given up on if that is unavailable.
"""

from __future__ import annotations

import io
import os
import re
import shutil
import subprocess
import tempfile
import zipfile
from dataclasses import dataclass

from PIL import Image, ImageOps

try:  # iPhone photos
    import pillow_heif  # type: ignore

    pillow_heif.register_heif_opener()
except Exception:  # pragma: no cover - optional
    pass

Image.MAX_IMAGE_PIXELS = 200_000_000

IMAGE_EXTS = {
    ".jpg", ".jpeg", ".jpe", ".jfif", ".png", ".webp", ".bmp", ".gif",
    ".tif", ".tiff", ".heic", ".heif", ".avif", ".ppm", ".pgm", ".tga", ".ico",
}
VECTOR_EXTS = {".emf", ".wmf", ".svg", ".eps", ".wmz", ".emz"}
WORD_ZIP_EXTS = {".docx", ".docm", ".dotx", ".dotm"}
OPENDOC_EXTS = {".odt", ".ott", ".odp", ".ods"}
DOC_EXTS = {".doc", ".dot"}
RTF_EXTS = {".rtf"}
PDF_EXTS = {".pdf"}

SUPPORTED_EXTS = (
    IMAGE_EXTS | VECTOR_EXTS | WORD_ZIP_EXTS | OPENDOC_EXTS | DOC_EXTS | RTF_EXTS | PDF_EXTS
)

_SOFFICE_CACHE: list[str | None] = []


@dataclass
class Extracted:
    image: Image.Image
    origin: str  # human-readable note for the report
    raw: bytes


# --------------------------------------------------------------- LibreOffice

def find_soffice(configured: str | None = None) -> str | None:
    if _SOFFICE_CACHE:
        return _SOFFICE_CACHE[0]
    candidates = []
    if configured:
        candidates.append(configured)
    for name in ("soffice", "soffice.exe", "libreoffice"):
        found = shutil.which(name)
        if found:
            candidates.append(found)
    candidates += [
        r"C:\Program Files\LibreOffice\program\soffice.exe",
        r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
        r"C:\Program Files\LibreOffice 7\program\soffice.exe",
        "/usr/bin/soffice",
        "/usr/bin/libreoffice",
        "/Applications/LibreOffice.app/Contents/MacOS/soffice",
    ]
    for c in candidates:
        if c and os.path.isfile(c):
            _SOFFICE_CACHE.append(c)
            return c
    _SOFFICE_CACHE.append(None)
    return None


def soffice_convert(src: str, target: str, soffice: str | None, timeout: int = 120) -> str | None:
    """
    Convert src to `target` (e.g. 'docx' or 'png') and return the new path.
    The caller owns the returned file's directory and must remove it - see
    soffice_convert_bytes for the version that cleans up after itself.
    """
    exe = find_soffice(soffice)
    if not exe:
        return None
    outdir = tempfile.mkdtemp(prefix="lo_")
    try:
        subprocess.run(
            [exe, "--headless", "--norestore", "--convert-to", target, "--outdir", outdir, src],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=timeout,
            check=False,
        )
        want = os.path.splitext(os.path.basename(src))[0] + "." + target.split(":")[0]
        path = os.path.join(outdir, want)
        if os.path.isfile(path):
            return path
        for f in os.listdir(outdir):  # LibreOffice sometimes sanitises the name
            if f.lower().endswith("." + target.split(":")[0].lower()):
                return os.path.join(outdir, f)
        return None
    except Exception:
        return None


# ------------------------------------------------------------ image opening

def soffice_convert_bytes(src: str, target: str, soffice: str | None) -> bytes | None:
    """Same as soffice_convert but returns the bytes and leaves no temp dir."""
    out = soffice_convert(src, target, soffice)
    if not out:
        return None
    try:
        with open(out, "rb") as fh:
            return fh.read()
    except OSError:
        return None
    finally:
        shutil.rmtree(os.path.dirname(out), ignore_errors=True)


def open_image(data: bytes, ext_hint: str = "", soffice: str | None = None) -> Image.Image | None:
    """Bytes -> Pillow image, falling back to LibreOffice for vector formats."""
    try:
        img = Image.open(io.BytesIO(data))
        img.load()
        return img
    except Exception:
        pass

    suffix = ext_hint if ext_hint.startswith(".") else _sniff_ext(data)
    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=suffix or ".bin")
    try:
        try:
            tmp.write(data)
        finally:
            tmp.close()
        png = soffice_convert_bytes(tmp.name, "png", soffice)
        if not png:
            return None
        try:
            img = Image.open(io.BytesIO(png))
            img.load()
            return img
        except Exception:
            return None
    finally:
        try:
            os.unlink(tmp.name)
        except OSError:
            pass


def _sniff_ext(data: bytes) -> str:
    if data[:4] == b"\x01\x00\x00\x00" or data[:4] == b" EMF":
        return ".emf"
    if data[:4] == b"\xd7\xcd\xc6\x9a" or data[:2] == b"\x01\x00":
        return ".wmf"
    if data[:5] == b"<?xml" or data[:4] == b"<svg":
        return ".svg"
    return ""


def _acceptable(img: Image.Image | None, min_px: int) -> bool:
    return bool(img) and min(img.size) >= min_px


# ------------------------------------------------------------------- docx

_REL_RE = re.compile(
    r'<Relationship\b[^>]*Id="(?P<id>[^"]+)"[^>]*Target="(?P<target>[^"]+)"[^>]*/?>', re.I
)
_RID_RE = re.compile(r'r:(?:embed|link|id)="([^"]+)"')


def _resolve(base_dir: str, target: str) -> str:
    parts = (base_dir.rstrip("/") + "/" + target).split("/")
    out: list[str] = []
    for p in parts:
        if p in ("", "."):
            continue
        if p == "..":
            if out:
                out.pop()
        else:
            out.append(p)
    return "/".join(out)


def _zip_ordered_images(z: zipfile.ZipFile, doc_part: str) -> list[str]:
    """Names of media parts, in the order the document body references them."""
    base = doc_part.rsplit("/", 1)[0] if "/" in doc_part else ""
    rels_part = f"{base}/_rels/{doc_part.rsplit('/', 1)[-1]}.rels" if base else f"_rels/{doc_part}.rels"
    relmap: dict[str, str] = {}
    try:
        rels = z.read(rels_part).decode("utf-8", "replace")
        for m in _REL_RE.finditer(rels):
            target = m.group("target")
            if target.startswith(("http:", "https:")):
                continue
            relmap[m.group("id")] = _resolve(base, target)
    except KeyError:
        pass

    ordered: list[str] = []
    try:
        xml = z.read(doc_part).decode("utf-8", "replace")
    except KeyError:
        xml = ""
    names = set(z.namelist())
    for rid in _RID_RE.findall(xml):
        part = relmap.get(rid)
        if part and part in names and part not in ordered:
            if "/media/" in part or "/Pictures/" in part:
                ordered.append(part)
    return ordered


def _zip_media_fallback(z: zipfile.ZipFile) -> list[str]:
    media = [n for n in z.namelist() if re.search(r"/(media|Pictures)/[^/]+$", n, re.I)]

    def key(n: str):
        m = re.search(r"(\d+)", n.rsplit("/", 1)[-1])
        return (int(m.group(1)) if m else 10**9, n)

    return sorted(media, key=key)


def from_zip_document(path: str, min_px: int, soffice: str | None) -> Extracted | None:
    try:
        z = zipfile.ZipFile(path)
    except Exception:
        return None
    with z:
        candidates: list[str] = []
        for part in ("word/document.xml", "content.xml"):
            if part in z.namelist():
                candidates += _zip_ordered_images(z, part)
        # headers/footers next (a scanned form may put the photo there)
        for n in z.namelist():
            if re.match(r"word/(header|footer)\d*\.xml$", n):
                candidates += _zip_ordered_images(z, n)
        for n in _zip_media_fallback(z):
            if n not in candidates:
                candidates.append(n)

        skipped = 0
        for name in candidates:
            try:
                data = z.read(name)
            except Exception:
                continue
            if len(data) < 512:
                skipped += 1
                continue
            img = open_image(data, os.path.splitext(name)[1], soffice)
            if _acceptable(img, min_px):
                note = f"{os.path.basename(name)}"
                if skipped:
                    note += f" (кичик {skipped} расм ўтказилди)"
                return Extracted(img, note, data)
            skipped += 1
    return None


# -------------------------------------------------------------------- rtf

_PICT_RE = re.compile(rb"\\pict\b")


def _pict_group_end(data: bytes, start: int) -> tuple[int, bytes | None]:
    """
    Walk an RTF group from `start` to its closing brace, honouring \\binN:
    the N bytes after that control word are raw binary and must be skipped
    wholesale, otherwise the first 0x7D byte inside a JPEG ends the group early
    and the picture comes out truncated.
    """
    depth = 1
    i = start
    binary: bytes | None = None
    n = len(data)
    while i < n and depth:
        c = data[i]
        if c == 0x5C:  # backslash - a control word may follow
            m = re.match(rb"\\bin(-?\d+)[ ]?", data[i : i + 24])
            if m:
                count = int(m.group(1))
                i += m.end()
                if count > 0:
                    if binary is None:
                        binary = data[i : i + count]
                    i += count
                continue
            i += 2  # skip the escaped character
            continue
        if c == 0x7B:
            depth += 1
        elif c == 0x7D:
            depth -= 1
            if depth == 0:
                return i, binary
        i += 1
    return i, binary


def from_rtf(path: str, min_px: int, soffice: str | None) -> Extracted | None:
    try:
        with open(path, "rb") as fh:
            data = fh.read()
    except OSError:
        return None
    pos = 0
    while True:
        m = _PICT_RE.search(data, pos)
        if not m:
            return None
        pos = m.end()
        end, binary = _pict_group_end(data, pos)
        chunk = data[pos:end]
        if binary is not None:
            raw = binary
        else:
            hexpart = re.sub(rb"\{[^}]*\}", b"", chunk)
            hexpart = re.sub(rb"\\[a-zA-Z]+-?\d* ?", b"", hexpart)
            hexpart = re.sub(rb"[^0-9a-fA-F]", b"", hexpart)
            if len(hexpart) % 2:
                hexpart = hexpart[:-1]
            try:
                raw = bytes.fromhex(hexpart.decode("ascii"))
            except Exception:
                continue
        if len(raw) < 512:
            continue
        img = open_image(raw, "", soffice)
        if _acceptable(img, min_px):
            return Extracted(img, "rtf \\pict", raw)


# ------------------------------------------------- old binary .doc scanning

def _scan_embedded(data: bytes, min_px: int, soffice: str | None) -> Extracted | None:
    """Find the earliest JPEG/PNG/GIF/BMP blob inside an arbitrary container."""
    found: list[tuple[int, bytes, str]] = []

    for m in re.finditer(rb"\xff\xd8\xff", data):
        start = m.start()
        end = data.find(b"\xff\xd9", start + 3)
        if end == -1:
            continue
        found.append((start, data[start : end + 2], "jpeg"))

    for m in re.finditer(rb"\x89PNG\r\n\x1a\n", data):
        start = m.start()
        end = data.find(b"IEND\xaeB`\x82", start)
        if end == -1:
            continue
        found.append((start, data[start : end + 8], "png"))

    for m in re.finditer(rb"GIF8[79]a", data):
        start = m.start()
        end = data.find(b"\x00\x3b", start)
        if end != -1:
            found.append((start, data[start : end + 2], "gif"))

    found.sort(key=lambda t: t[0])
    for _, raw, kind in found:
        if len(raw) < 1024:
            continue
        img = open_image(raw, "", soffice)
        if _acceptable(img, min_px):
            return Extracted(img, f"ички {kind}", raw)
    return None


def from_doc(path: str, min_px: int, soffice: str | None) -> Extracted | None:
    # Preferred: let LibreOffice turn it into a .docx and read it properly, so
    # the "first image in the document" really is document order.
    converted = soffice_convert(path, "docx", soffice)
    if converted:
        try:
            got = from_zip_document(converted, min_px, soffice)
            if got:
                return Extracted(got.image, f"LibreOffice → {got.origin}", got.raw)
        finally:
            shutil.rmtree(os.path.dirname(converted), ignore_errors=True)
    try:
        with open(path, "rb") as fh:
            data = fh.read()
    except OSError:
        return None
    return _scan_embedded(data, min_px, soffice)


# -------------------------------------------------------------------- pdf

def from_pdf(path: str, min_px: int, soffice: str | None) -> Extracted | None:
    try:
        import fitz  # type: ignore  # pymupdf, optional
    except Exception:
        try:
            with open(path, "rb") as fh:
                return _scan_embedded(fh.read(), min_px, soffice)
        except OSError:
            return None
    doc = None
    try:
        doc = fitz.open(path)
        for page in doc:
            for info in page.get_images(full=True):
                raw = doc.extract_image(info[0])
                img = open_image(raw["image"], "." + raw.get("ext", "png"), soffice)
                if _acceptable(img, min_px):
                    return Extracted(img, "pdf расм", raw["image"])
    except Exception:
        return None
    finally:
        if doc is not None:
            try:
                doc.close()
            except Exception:
                pass
    return None


# ------------------------------------------------------------- entry point

def extract(path: str, min_px: int = 120, soffice: str | None = None) -> Extracted | None:
    ext = os.path.splitext(path)[1].lower()
    try:
        if ext in IMAGE_EXTS or ext in VECTOR_EXTS:
            with open(path, "rb") as fh:
                data = fh.read()
            img = open_image(data, ext, soffice)
            if _acceptable(img, min_px):
                return Extracted(img, "расм файли", data)
            return None
        if ext in WORD_ZIP_EXTS or ext in OPENDOC_EXTS:
            return from_zip_document(path, min_px, soffice)
        if ext in RTF_EXTS:
            return from_rtf(path, min_px, soffice)
        if ext in DOC_EXTS:
            # Some ".doc" files are actually zip-based docx or RTF with the
            # wrong extension - very common in real archives.
            with open(path, "rb") as fh:
                head = fh.read(8)
            if head[:2] == b"PK":
                return from_zip_document(path, min_px, soffice)
            if head[:5] == b"{\\rtf":
                return from_rtf(path, min_px, soffice)
            return from_doc(path, min_px, soffice)
        if ext in PDF_EXTS:
            return from_pdf(path, min_px, soffice)
    except Exception:
        return None
    return None


# -------------------------------------------------------------- processing

def to_jpeg(img: Image.Image, max_edge: int, quality: int) -> bytes:
    img = ImageOps.exif_transpose(img)
    if img.mode in ("RGBA", "LA", "P"):
        img = img.convert("RGBA")
        bg = Image.new("RGB", img.size, (255, 255, 255))
        bg.paste(img, mask=img.split()[-1])
        img = bg
    elif img.mode != "RGB":
        img = img.convert("RGB")
    if max(img.size) > max_edge:
        scale = max_edge / max(img.size)
        img = img.resize((max(1, int(img.width * scale)), max(1, int(img.height * scale))), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=quality, optimize=True, progressive=True)
    return buf.getvalue()
