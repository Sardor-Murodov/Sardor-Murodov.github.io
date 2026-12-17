#!/usr/bin/env python3
"""Build the Sardor Murodov academic website.

Run from anywhere:

    python tools/build.py                              # regenerate pages and data bundle
    python tools/build.py --site-url https://example.org/   # also canonical URLs, sitemap, Open Graph URLs
    python tools/build.py --fetch-cif                  # download CIF files listed by COD id
    python tools/build.py --check-orcid                # list ORCID works that are missing on the site

Only the Python standard library is required. If Pillow is installed
(`pip install pillow`), a profile photo dropped into assets/images/ is converted
to WebP automatically.

The JSON files in data/ are the single source of truth. This script never edits
them; it only reads them and writes generated files.
"""
from __future__ import annotations

import argparse
import hashlib
import datetime as dt
import html
import json
import re
import shutil
import struct
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT_VERSION = hashlib.sha256((ROOT / "script.js").read_bytes()).hexdigest()[:12]
STYLE_VERSION = hashlib.sha256((ROOT / "style.css").read_bytes()).hexdigest()[:12]
DATA = ROOT / "data"
LANGS = ("en", "ru", "uz")
TODAY = dt.date.today().isoformat()
WARNINGS: list[str] = []


def warn(msg: str) -> None:
    WARNINGS.append(msg)


# --------------------------------------------------------------------------- data
def load(name: str):
    path = DATA / f"{name}.json"
    if not path.exists():
        warn(f"data/{name}.json is missing; an empty record is used")
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        sys.exit(f"ERROR: data/{name}.json is not valid JSON: {exc}")


def L(value, lang="en"):
    """Pick a language from {"en":…, "ru":…, "uz":…} or return plain values."""
    if isinstance(value, dict):
        return value.get(lang) or value.get("en") or next(iter(value.values()), "")
    return value if value is not None else ""


def e(value) -> str:
    return html.escape(str(value if value is not None else ""), quote=True)


def l10n_attr(value) -> str:
    """data-l10n attribute so script.js can swap the text when the language changes."""
    if isinstance(value, dict):
        return f" data-l10n='{e(json.dumps({k: value.get(k) or value.get('en') for k in LANGS}, ensure_ascii=False))}'"
    return ""


def valid_url(url: str) -> bool:
    return isinstance(url, str) and bool(re.match(r"^(https?://[^\s]+|mailto:[^\s]+)$", url))


DOI_RE = re.compile(r"^10\.\d{4,9}/\S+$")


# --------------------------------------------------------------------------- assets
def image_size(path: Path):
    """Width and height of PNG, JPEG, WebP, GIF or SVG files without Pillow."""
    data = path.read_bytes()
    try:
        if data[:8] == b"\x89PNG\r\n\x1a\n":
            return struct.unpack(">II", data[16:24])
        if data[:6] in (b"GIF87a", b"GIF89a"):
            return struct.unpack("<HH", data[6:10])
        if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
            chunk = data[12:16]
            if chunk == b"VP8 ":
                w, h = struct.unpack("<HH", data[26:30])
                return w & 0x3FFF, h & 0x3FFF
            if chunk == b"VP8L":
                b = data[21:25]
                w = 1 + (((b[1] & 0x3F) << 8) | b[0])
                h = 1 + (((b[3] & 0xF) << 10) | (b[2] << 2) | ((b[1] & 0xC0) >> 6))
                return w, h
            if chunk == b"VP8X":
                w = 1 + int.from_bytes(data[24:27], "little")
                h = 1 + int.from_bytes(data[27:30], "little")
                return w, h
        if data[:2] == b"\xff\xd8":
            i = 2
            while i < len(data):
                if data[i] != 0xFF:
                    i += 1
                    continue
                marker = data[i + 1]
                if marker in (0xC0, 0xC1, 0xC2):
                    h, w = struct.unpack(">HH", data[i + 5:i + 9])
                    return w, h
                seg = struct.unpack(">H", data[i + 2:i + 4])[0]
                i += 2 + seg
        if path.suffix.lower() == ".svg":
            text = data.decode("utf-8", "ignore")
            vb = re.search(r'viewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)', text)
            if vb:
                return round(float(vb.group(1))), round(float(vb.group(2)))
            w = re.search(r'\swidth="([\d.]+)', text)
            h = re.search(r'\sheight="([\d.]+)', text)
            if w and h:
                return round(float(w.group(1))), round(float(h.group(1)))
    except (struct.error, IndexError, ValueError):
        pass
    return None


def find_first(folder: Path, stem: str, exts):
    for ext in exts:
        p = folder / f"{stem}{ext}"
        if p.exists():
            return p
    return None


def prepare_photo(profile: dict):
    if profile.get("photo"):
        return profile["photo"]
    folder = ROOT / "assets" / "images"
    src = find_first(folder, "profile", (".webp", ".avif", ".jpg", ".jpeg", ".png"))
    if not src:
        return None
    if src.suffix.lower() in (".jpg", ".jpeg", ".png"):
        try:
            from PIL import Image, ImageOps  # type: ignore
            out = folder / "profile.webp"
            if not out.exists() or out.stat().st_mtime < src.stat().st_mtime:
                with Image.open(src) as im:
                    im = ImageOps.exif_transpose(im).convert("RGB")
                    if im.width > 640:
                        im = im.resize((640, round(im.height * 640 / im.width)), Image.LANCZOS)
                    im.save(out, "WEBP", quality=86, method=6)
                print(f"  photo: converted {src.name} -> profile.webp")
            src = out
        except ImportError:
            warn("Pillow is not installed, so the photo is used without WebP conversion (pip install pillow)")
    size = image_size(src) or (480, 600)
    return {"src": f"assets/images/{src.name}", "width": size[0], "height": size[1]}


def prepare_logo(profile: dict, dark=False):
    key = "logoDark" if dark else "logo"
    if profile.get(key):
        return profile[key]
    folder = ROOT / "assets" / "logos"
    src = find_first(folder, "logo-dark" if dark else "logo", (".svg", ".webp", ".png"))
    if not src:
        return None
    size = image_size(src) or (120, 120)
    return {"src": f"assets/logos/{src.name}", "width": size[0], "height": size[1]}


def prepare_favicon(logo):
    fav = ROOT / "assets" / "icons" / "favicon.svg"
    if logo and logo["src"].endswith(".svg"):
        if not fav.exists() or "generated-monogram" in fav.read_text(encoding="utf-8", errors="ignore"):
            shutil.copyfile(ROOT / logo["src"], fav)
            print("  favicon: copied from logo.svg")
    if not fav.exists():
        fav.write_text(MONOGRAM_FAVICON, encoding="utf-8")


MONOGRAM_FAVICON = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><!-- generated-monogram: replaced automatically when assets/logos/logo.svg is added -->
<rect width="64" height="64" rx="14" fill="#18151D"/>
<text x="32" y="42" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="27" font-weight="700" fill="#FFFFFF">SM</text>
<rect x="18" y="48" width="28" height="3" rx="1.5" fill="#9966CC"/>
</svg>
"""


def prepare_cv(profile: dict):
    cv = dict(profile.get("cv") or {})
    file = cv.get("file") or "documents/CV.pdf"
    path = ROOT / file
    if not path.exists():
        return None
    cv["file"] = file
    if not cv.get("updated"):
        cv["updated"] = dt.date.fromtimestamp(path.stat().st_mtime).isoformat()
    if not cv.get("pages"):
        count = len(re.findall(rb"/Type\s*/Page[^s]", path.read_bytes()))
        cv["pages"] = count or None
    return cv


def attach_structures(pubs: list):
    folder = ROOT / "structures"
    for p in pubs:
        s = p.get("structure")
        if not s:
            continue
        if s.get("file") and not (ROOT / s["file"]).exists():
            warn(f"publication {p['id']}: structure file {s['file']} not found")
            s.pop("file")
        if not s.get("file"):
            for key in filter(None, (s.get("cod"), s.get("ccdc"), p["id"])):
                for sub, ext in (("cif", ".cif"), ("xyz", ".xyz"), ("pdb", ".pdb")):
                    cand = folder / sub / f"{key}{ext}"
                    if cand.exists():
                        s["file"] = cand.relative_to(ROOT).as_posix()
                        s["format"] = ext[1:]
                        break
                if s.get("file"):
                    break


def fetch_cifs(pubs: list):
    folder = ROOT / "structures" / "cif"
    folder.mkdir(parents=True, exist_ok=True)
    for p in pubs:
        cod = (p.get("structure") or {}).get("cod")
        if not cod:
            continue
        target = folder / f"{cod}.cif"
        if target.exists():
            print(f"  CIF {cod}: already present")
            continue
        url = f"https://www.crystallography.net/cod/{cod}.cif"
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "murodov-site-build"}), timeout=30) as r:
                body = r.read()
            if b"_cell_length_a" not in body:
                warn(f"COD {cod}: the download does not look like a CIF file")
                continue
            target.write_bytes(body)
            print(f"  CIF {cod}: saved to {target.relative_to(ROOT).as_posix()}")
        except (urllib.error.URLError, TimeoutError) as exc:
            warn(f"COD {cod}: download failed ({exc})")


def check_orcid(profile: dict, pubs: list):
    oid = profile.get("orcidId")
    if not oid:
        print("No orcidId in profile.json")
        return
    url = f"https://pub.orcid.org/v3.0/{oid}/works"
    try:
        req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "murodov-site-build"})
        with urllib.request.urlopen(req, timeout=30) as r:
            works = json.load(r)
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        print(f"ORCID request failed: {exc}")
        return
    known = {(p.get("doi") or "").lower() for p in pubs}
    missing = []
    for group in works.get("group", []):
        summary = (group.get("work-summary") or [{}])[0]
        title = ((summary.get("title") or {}).get("title") or {}).get("value", "")
        dois = [x.get("external-id-value", "") for x in (group.get("external-ids") or {}).get("external-id", []) if x.get("external-id-type") == "doi"]
        for d in dois:
            if d.lower() not in known:
                missing.append((d, title))
    if not missing:
        print("ORCID: every DOI on the ORCID record is already in data/publications.json")
    else:
        print("ORCID works not yet on the site (add them to data/publications.json after checking):")
        for d, title in missing:
            print(f"  {d}  {title}")


# --------------------------------------------------------------------------- citations
def initials(given: str) -> str:
    if not given:
        return ""
    if "." in given:
        return re.sub(r"\s+", " ", given).strip()
    return " ".join(f"{part[0].upper()}." for part in re.split(r"[\s-]+", given) if part)


def author_short(a):
    return f"{a['family']}, {initials(a.get('given', ''))}"


def doi_url(p):
    return f"https://doi.org/{p['doi']}" if p.get("doi") else (p.get("url") or "")


def apa(p):
    names = [author_short(a) for a in p.get("authors", [])]
    if len(names) == 1:
        who = names[0]
    elif len(names) == 2:
        who = f"{names[0]}, & {names[1]}"
    elif len(names) <= 20:
        who = ", ".join(names[:-1]) + f", & {names[-1]}"
    else:
        who = ", ".join(names[:19]) + f", … {names[-1]}"
    src = p.get("journal", "")
    if p.get("volume"):
        src += f", {p['volume']}"
    if p.get("issue"):
        src += f"({p['issue']})" if p.get("volume") else f", {p['issue']}"
    if p.get("pages"):
        src += f", {p['pages']}"
    title = p["title"] if p["title"].endswith((".", "?", "!")) else p["title"] + "."
    link = doi_url(p)
    return f"{who} ({p['year']}). {title} {src}." + (f" {link}" if link else "")


def validate(pubs: list):
    seen = set()
    for p in pubs:
        pid = p.get("id")
        if not pid or not re.match(r"^[a-z0-9][a-z0-9-]*$", pid):
            sys.exit(f"ERROR: publication id {pid!r} must use lower-case letters, digits and hyphens")
        if pid in seen:
            sys.exit(f"ERROR: duplicate publication id {pid}")
        seen.add(pid)
        for field in ("title", "year", "authors", "journal"):
            if not p.get(field):
                warn(f"publication {pid}: missing {field}")
        if p.get("doi") and not DOI_RE.match(p["doi"]):
            warn(f"publication {pid}: DOI {p['doi']!r} does not look valid")
        if not any(a.get("self") for a in p.get("authors", [])):
            warn(f"publication {pid}: no author is marked with \"self\": true")
        for key in ("url", "pdf", "supplementary"):
            if p.get(key) and not (valid_url(p[key]) or (ROOT / p[key]).exists()):
                warn(f"publication {pid}: {key} {p[key]!r} is neither a valid URL nor an existing file")


# --------------------------------------------------------------------------- shared markup
ICONS = {
    "arrow-right": '<path d="M5 12h14M13 6l6 6-6 6"/>',
    "arrow-left": '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    "caret": '<path d="m6 9 6 6 6-6"/>',
    "menu": '<path d="M4 7h16M4 12h16M4 17h16"/>',
    "close": '<path d="M6 6l12 12M18 6 6 18"/>',
    "sun": '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    "moon": '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
    "mail": '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 6.5 8.5 6 8.5-6"/>',
    "pin": '<path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
    "external": '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    "download": '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
    "copy": '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
    "quote": '<path d="M7 7h4v4c0 3-1.5 5-4 6M14 7h4v4c0 3-1.5 5-4 6"/>',
    "file": '<path d="M14 3H7a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7z"/><path d="M14 3v4h4"/>',
    "article": '<path d="M6 3h9l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M8.5 10h7M8.5 13.5h7M8.5 17h4"/>',
    "cap": '<path d="m2 9 10-5 10 5-10 5z"/><path d="M6 11v5c2 2 10 2 12 0v-5M22 9v5"/>',
    "flask": '<path d="M9 3h6M10 3v6L4.5 18.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3"/><path d="M7.5 15h9"/>',
    "award": '<circle cx="12" cy="9" r="5"/><path d="m8.5 13-1.5 8 5-2.5 5 2.5-1.5-8"/>',
    "podium": '<rect x="3" y="4" width="18" height="12" rx="1"/><path d="M12 16v4M8 20h8"/>',
    "certificate": '<rect x="3" y="4" width="18" height="13" rx="1"/><path d="M7 8h10M7 11h6"/><circle cx="16" cy="15" r="2.5"/><path d="m14.8 17-.8 4 2-1 2 1-.8-4"/>',
    "cv": '<path d="M6 3h9l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><circle cx="12" cy="11" r="2.5"/><path d="M8 17.5c.8-2 2.2-3 4-3s3.2 1 4 3"/>',
    "cube": '<path d="M12 2.5 20.5 7v10L12 21.5 3.5 17V7z"/><path d="M3.5 7 12 11.5 20.5 7M12 11.5v10"/>',
    "expand": '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
    "book": '<path d="M4 5a2 2 0 0 1 2-2h13v15H6a2 2 0 0 0-2 2z"/><path d="M4 20a2 2 0 0 0 2 2h13v-4"/>',
    "search": '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    "plus": '<path d="M12 5v14M5 12h14"/>',
    "minus": '<path d="M5 12h14"/>',
    "fit": '<path d="M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4"/>',
    "code": '<path d="m8 8-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14"/>',
    "list": '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
    "contrast": '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17a8.5 8.5 0 0 0 0-17z" fill="currentColor"/>',
    "chev-left": '<path d="m15 6-6 6 6 6"/>',
    "chev-right": '<path d="m9 6 6 6-6 6"/>',
    "terminal": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M12 15h5"/>',
}
SPRITE = '<svg xmlns="http://www.w3.org/2000/svg" style="position:absolute;width:0;height:0;overflow:hidden" aria-hidden="true">' + "".join(
    f'<symbol id="i-{k}" viewBox="0 0 24 24">{v}</symbol>' for k, v in ICONS.items()) + "</svg>"


def icon(name, cls=""):
    return f'<svg class="icon {cls}" aria-hidden="true" focusable="false"><use href="#i-{name}"></use></svg>'


EARLY = ("<script>(function(){try{var d=document.documentElement,t=localStorage.getItem('theme');"
         "if(t==='dark'||t==='light')d.dataset.theme=t;var l=localStorage.getItem('lang');"
         "if(l==='ru'||l==='en')d.lang=l;else if(l==='uz')d.lang='uz-Latn';}catch(e){}})();</script>")


class Site:
    def __init__(self, args):
        self.args = args
        self.profile = load("profile")
        self.pubs_doc = load("publications")
        self.pubs = self.pubs_doc.get("items", [])
        self.projects = load("projects").get("items", [])
        self.education = load("education")
        self.research = load("research")
        self.grants = load("grants")
        self.conferences = load("conferences")
        self.documents = load("documents")
        self.library = load("library")
        self.i18n = load("translations")
        site = self.profile.setdefault("site", {})
        if args.site_url:
            site["url"] = args.site_url
        url = (site.get("url") or "").strip()
        if url and not url.endswith("/"):
            url += "/"
        self.url = url
        self.t = self.i18n.get("en", {})

    # ---- helpers
    def tr(self, key, lang="en", **kw):
        s = self.i18n.get(lang, {}).get(key, self.i18n.get("en", {}).get(key, key))
        if isinstance(s, dict):
            s = s.get("other", "")
        for k, v in kw.items():
            s = s.replace("{" + k + "}", str(v))
        return s

    def ti(self, key):
        """Element text in English with data-i18n so the browser localises it."""
        return f'<span data-i18n="{e(key)}">{e(self.tr(key))}</span>'

    def abs_url(self, path: str) -> str:
        return (self.url + path.lstrip("/")) if self.url else ""

    def doc_categories(self):
        cats = []
        if self.pubs:
            cats.append(("publications", len(self.pubs)))
        if self.documents.get("theses"):
            cats.append(("theses", len(self.documents["theses"])))
        if self.projects:
            cats.append(("projects", len(self.projects)))
        n = len(self.grants.get("awards", [])) + len(self.grants.get("grants", []))
        if n:
            cats.append(("grants", n))
        if self.conferences.get("items"):
            cats.append(("conferences", len(self.conferences["items"])))
        if self.documents.get("certificates"):
            cats.append(("certificates", len(self.documents["certificates"])))
        if self.profile.get("cv"):
            cats.append(("cv", None))
        return cats

    # ---- chrome
    def head(self, *, r, title, desc, path, lang="en", og_type="website", jsonld=None, extra="", title_l10n=None, noindex=False):
        canonical = self.abs_url(path)
        photo = self.profile.get("photo")
        og_image = self.abs_url(photo["src"]) if (photo and self.url) else ""
        parts = [
            "<!doctype html>",
            f'<html lang="{lang}" data-theme="light">',
            "<head>",
            '<meta charset="utf-8">',
            '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
            f"<title>{e(title)}</title>",
            f'<meta name="description" content="{e(desc)}">',
            f'<meta name="author" content="{e(self.profile.get("name", ""))}">',
            '<meta name="robots" content="noindex">' if noindex else '<meta name="robots" content="index, follow">',
            '<meta name="theme-color" content="#FBFAF7">',
            '<meta name="color-scheme" content="light dark">',
        ]
        if path == "":
            ver = (self.profile.get("site") or {}).get("verification") or {}
            if ver.get("google"):
                parts.append(f'<meta name="google-site-verification" content="{e(ver["google"])}">')
            if ver.get("yandex"):
                parts.append(f'<meta name="yandex-verification" content="{e(ver["yandex"])}">')
            if ver.get("bing"):
                parts.append(f'<meta name="msvalidate.01" content="{e(ver["bing"])}">')
        if canonical:
            parts.append(f'<link rel="canonical" href="{e(canonical)}">')
        parts += [
            f'<meta property="og:type" content="{og_type}">',
            f'<meta property="og:site_name" content="{e(self.profile.get("name", ""))}">',
            f'<meta property="og:title" content="{e(title)}">',
            f'<meta property="og:description" content="{e(desc)}">',
            '<meta property="og:locale" content="en_GB">',
            '<meta property="og:locale:alternate" content="ru_RU">',
            '<meta property="og:locale:alternate" content="uz_UZ">',
        ]
        if canonical:
            parts.append(f'<meta property="og:url" content="{e(canonical)}">')
        if og_image:
            parts.append(f'<meta property="og:image" content="{e(og_image)}">')
        parts += [
            f'<meta name="twitter:card" content="{"summary_large_image" if og_image else "summary"}">',
            f'<meta name="twitter:title" content="{e(title)}">',
            f'<meta name="twitter:description" content="{e(desc)}">',
            f'<link rel="icon" href="{r}assets/icons/favicon.svg" type="image/svg+xml">',
            f'<link rel="apple-touch-icon" href="{r}assets/icons/apple-touch-icon.png">',
            f'<link rel="preload" href="{r}assets/fonts/golos-text-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>',
            f'<link rel="preload" href="{r}assets/fonts/literata-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>',
            f'<link rel="stylesheet" href="{r}style.css?v={STYLE_VERSION}">',
            EARLY,
        ]
        if jsonld:
            parts.append('<script type="application/ld+json">' + json.dumps(jsonld, ensure_ascii=False).replace("</", "<\\/") + "</script>")
        if title_l10n:
            parts.append("<meta name=\"x-title\" data-title-l10n='" + e(json.dumps(title_l10n, ensure_ascii=False)) + "'>")
        parts.append(extra)
        parts.append("</head>")
        return "\n".join(p for p in parts if p)

    def link(self, r, route):
        return f"#{route}" if r == "" else f"{r}#{route}"

    def header(self, r):
        logo = self.profile.get("logo")
        logo_html = ""
        if logo:
            h = 42
            w = round(logo["width"] * h / max(1, logo["height"]))
            logo_html = f'<img class="brand__logo" src="{r}{e(logo["src"])}" width="{w}" height="{h}" alt="" decoding="async">'
        docs = self.doc_categories()
        lib = self.library
        dd_docs = "".join(
            f'<li><a class="dropdown__link" href="{self.link(r, cid)}">{self.ti("docs." + cid)}'
            f'{f"<span class=dropdown__count>{n}</span>" if n else ""}</a></li>' for cid, n in docs)
        lib_items = [f'<li><a class="dropdown__link" href="{self.link(r, "library")}">{self.ti("nav.allResources")}</a></li>']
        if lib.get("manuals"):
            lib_items.append('<li class="dropdown__sep" role="presentation"></li>')
            lib_items += [f'<li><a class="dropdown__link" href="{r}manuals/{e(m["slug"])}/"><span{l10n_attr(m["title"])}>{e(L(m["title"]))}</span></a></li>' for m in lib["manuals"]]
        if lib.get("books"):
            lib_items.append('<li class="dropdown__sep" role="presentation"></li>')
            lib_items += [f'<li><a class="dropdown__link" href="{r}library/{e(b["slug"])}/"><span{l10n_attr(b["title"])}>{e(L(b["title"]))}</span></a></li>' for b in lib["books"]]
        simple = lambda key, route: (f'<li class="nav__item" data-nav-item="{route}"><a class="nav__link" href="{self.link(r, route)}">{self.ti(key)}</a></li>')
        dropdown = lambda key, section, items: (
            f'<li class="nav__item nav__item--dropdown" data-nav-item="{section}">'
            f'<button class="nav__link" type="button" aria-expanded="false" aria-controls="dd-{section}" data-dropdown>{self.ti(key)}{icon("caret", "nav__caret")}</button>'
            f'<div class="dropdown" id="dd-{section}"><ul class="dropdown__panel">{items}</ul></div></li>')
        lang_switch = ('<div class="lang-switch" role="group" data-i18n-attr="aria-label:nav.language" aria-label="Language">'
                       + "".join(f'<button type="button" class="lang-switch__btn" data-lang="{l}" lang="{l}" aria-pressed="{str(l == "en").lower()}">{l.upper()}</button>' for l in LANGS)
                       + "</div>")
        theme_btn = (f'<button type="button" class="btn-icon theme-toggle" data-action="theme" data-i18n-attr="aria-label:nav.theme;title:nav.theme" aria-label="{e(self.tr("nav.theme"))}">'
                     f'{icon("moon", "icon-moon")}{icon("sun", "icon-sun")}</button>')
        nav = (f'<nav class="nav" data-i18n-attr="aria-label:nav.primary" aria-label="Main navigation"><ul class="nav__list">'
               f'{simple("nav.home", "home")}{simple("nav.about", "about")}'
               f'{dropdown("nav.documents", "documents", dd_docs) if docs else ""}'
               f'{simple("nav.research", "research")}'
               f'{dropdown("nav.library", "library", "".join(lib_items))}'
               f'{simple("nav.contact", "contact")}</ul></nav>')
        mob_sub = lambda section, items: (
            f'<li><button class="mobile-nav__link" type="button" aria-expanded="false" aria-controls="mn-{section}" data-disclosure="{section}">{self.ti("nav." + section)}{icon("caret", "nav__caret")}</button>'
            f'<ul class="mobile-nav__sub" id="mn-{section}" hidden>{items}</ul></li>')
        mob_docs = "".join(f'<li><a href="{self.link(r, cid)}">{self.ti("docs." + cid)}{f"<span class=muted>{n}</span>" if n else ""}</a></li>' for cid, n in docs)
        mob_lib = (f'<li><a href="{self.link(r, "library")}">{self.ti("nav.allResources")}</a></li>'
                   + "".join(f'<li><a href="{r}manuals/{e(m["slug"])}/"><span{l10n_attr(m["title"])}>{e(L(m["title"]))}</span></a></li>' for m in lib.get("manuals", []))
                   + "".join(f'<li><a href="{r}library/{e(b["slug"])}/"><span{l10n_attr(b["title"])}>{e(L(b["title"]))}</span></a></li>' for b in lib.get("books", [])))
        mobile = (f'<div class="mobile-nav" id="mobile-nav" hidden><ul class="mobile-nav__list">'
                  f'<li><a class="mobile-nav__link" href="{self.link(r, "home")}">{self.ti("nav.home")}</a></li>'
                  f'<li><a class="mobile-nav__link" href="{self.link(r, "about")}">{self.ti("nav.about")}</a></li>'
                  f'{mob_sub("documents", mob_docs) if docs else ""}'
                  f'<li><a class="mobile-nav__link" href="{self.link(r, "research")}">{self.ti("nav.research")}</a></li>'
                  f'{mob_sub("library", mob_lib)}'
                  f'<li><a class="mobile-nav__link" href="{self.link(r, "contact")}">{self.ti("nav.contact")}</a></li>'
                  f'</ul><div class="mobile-nav__tools">{lang_switch}{theme_btn}</div></div>')
        return (f'<a class="skip-link" href="#main">{self.ti("nav.skip")}</a>\n'
                f'<header class="site-header"><div class="container site-header__inner">'
                f'<a class="brand" href="{self.link(r, "home")}" data-i18n-attr="aria-label:nav.homeLabel" aria-label="{e(self.tr("nav.homeLabel"))}">{logo_html}<span class="brand__name">{e(self.profile.get("name", ""))}</span></a>'
                f'{nav}<div class="header-tools header-tools--desktop">{lang_switch}{theme_btn}</div>'
                f'<button type="button" class="btn-icon menu-toggle" aria-expanded="false" aria-controls="mobile-nav" data-i18n-attr="aria-label:nav.openMenu" aria-label="Open menu"><svg class="icon" aria-hidden="true"><use href="#i-menu"></use></svg></button>'
                f'</div><div class="reading-progress" hidden></div></header>\n{mobile}')

    def footer(self, r):
        p = self.profile
        logo = p.get("logoDark")
        logo_html = ""
        if logo:
            w = round(logo["width"] * 36 / max(1, logo["height"]))
            logo_html = f'<img class="brand__logo" src="{r}{e(logo["src"])}" width="{w}" height="36" alt="" loading="lazy">'
        links = p.get("links", {})
        names = {"orcid": "ORCID", "googleScholar": "Google Scholar", "scopus": "Scopus", "researchGate": "ResearchGate", "webOfScience": "Web of Science", "lens": "Lens", "linkedin": "LinkedIn", "github": "GitHub"}
        prof = "".join(f'<li><a href="{e(links[k])}" rel="me noopener" target="_blank">{v}</a></li>' for k, v in names.items() if valid_url(links.get(k, "")))
        if p.get("email"):
            prof += f'<li><a href="mailto:{e(p["email"])}">{e(p["email"])}</a></li>'
        navs = [("nav.home", "home"), ("nav.about", "about"), ("docs.publications", "publications"), ("nav.research", "research"), ("nav.library", "library"), ("nav.contact", "contact")]
        nav = "".join(f'<li><a href="{self.link(r, route)}">{self.ti(key)}</a></li>' for key, route in navs)
        lib = "".join(f'<li><a href="{r}manuals/{e(m["slug"])}/"><span{l10n_attr(m["title"])}>{e(L(m["title"]))}</span></a></li>' for m in self.library.get("manuals", []))
        lib += "".join(f'<li><a href="{r}library/{e(b["slug"])}/"><span{l10n_attr(b["title"])}>{e(L(b["title"]))}</span></a></li>' for b in self.library.get("books", []))
        privacy = p.get("site", {}).get("privacyPolicy")
        privacy_html = f'<a href="{r}{e(privacy)}">{self.ti("footer.privacy")}</a>' if privacy else ""
        return (f'<footer class="site-footer"><div class="container site-footer__grid">'
                f'<div class="site-footer__brand"><a class="brand" href="{self.link(r, "home")}">{logo_html}<span class="brand__name">{e(p.get("name", ""))}</span></a>'
                f'<p class="site-footer__tag"{l10n_attr(p.get("title"))}>{e(L(p.get("title")))}</p></div>'
                f'<div><p class="site-footer__title">{self.ti("footer.navigation")}</p><ul class="site-footer__list">{nav}</ul></div>'
                f'<div><p class="site-footer__title">{self.ti("footer.library")}</p><ul class="site-footer__list">{lib}</ul></div>'
                f'<div><p class="site-footer__title">{self.ti("footer.profiles")}</p><ul class="site-footer__list">{prof}</ul></div>'
                f'</div><div class="container"><div class="site-footer__bottom"><span>© <span data-year>{dt.date.today().year}</span> {e(p.get("name", ""))}</span>'
                f'<span class="site-footer__links">{privacy_html}<button type="button" class="site-footer__top" data-action="top">{self.ti("footer.top")}</button></span></div></div></footer>')

    def page(self, *, r, title, desc, path, body, page="content", lang="en", math=False, jsonld=None, title_l10n=None, extra_head="", noindex=False, data_script=None, footer=True, scripts_after=""):
        section = "library" if path.startswith(("manuals/", "library/")) else "documents" if path.startswith("publications/") else ""
        scripts = [f'<script src="{r}data/i18n.js" defer></script>']
        if data_script:
            scripts = [f'<script src="{r}{data_script}" defer></script>']
        scripts.append(f'<script src="{r}script.js?v={SCRIPT_VERSION}" defer></script>')
        attrs = f' data-page="{page}" data-base="{r}"' + (f' data-section="{section}"' if section else "") + (' data-math="true"' if math else "")
        return (self.head(r=r, title=title, desc=desc, path=path, lang=lang, jsonld=jsonld, title_l10n=title_l10n, extra=extra_head, noindex=noindex)
                + "\n" + "\n".join(scripts) + f"\n<body{attrs}>\n{SPRITE}\n{self.header(r)}\n<main id=\"main\" tabindex=\"-1\">\n{body}\n</main>\n{self.footer(r) if footer else ""}{scripts_after}\n</body>\n</html>\n")

    # ---- structured data
    def person_ld(self):
        p = self.profile
        same = [v for v in p.get("links", {}).values() if valid_url(v)]
        orgs = [{"@type": "CollegeOrUniversity" if "University" in a["organization"] else "Organization", "name": a["organization"], **({"url": a["url"]} if a.get("url") else {})}
                for a in p.get("affiliations", []) if a.get("current")]
        ld = {
            "@context": "https://schema.org",
            "@type": "Person",
            "name": p.get("name"),
            "givenName": p.get("givenName"),
            "familyName": p.get("familyName"),
            "jobTitle": L(p.get("title")),
            "description": L(p.get("headline")),
            "email": f"mailto:{p['email']}" if p.get("email") else None,
            "affiliation": orgs or None,
            "alumniOf": [{"@type": "CollegeOrUniversity", "name": n} for n in dict.fromkeys(x["institution"] for x in self.education.get("timeline", []) if x.get("kind") == "education" and x.get("end"))] or None,
            "knowsAbout": [L(a["title"]) for a in self.research.get("areas", [])],
            "knowsLanguage": [L(x["name"]) for x in p.get("languages", [])],
            "sameAs": same or None,
            "identifier": {"@type": "PropertyValue", "propertyID": "ORCID", "value": p["orcidId"]} if p.get("orcidId") else None,
            "url": self.url or None,
            "image": self.abs_url(p["photo"]["src"]) if p.get("photo") and self.url else None,
        }
        return {k: v for k, v in ld.items() if v}

    def article_ld(self, pub):
        ld = {
            "@context": "https://schema.org",
            "@type": "ScholarlyArticle",
            "headline": pub["title"][:110],
            "name": pub["title"],
            "author": [{"@type": "Person", "name": f'{a.get("given", "")} {a["family"]}'.strip()} for a in pub.get("authors", [])],
            "datePublished": pub.get("published") or str(pub.get("year")),
            "isPartOf": {"@type": "Periodical", "name": pub.get("journal"), **({"issn": pub["issn"]} if pub.get("issn") else {})},
            "keywords": ", ".join(pub.get("keywords", [])) or None,
            "abstract": pub.get("abstract") or pub.get("summary") or None,
            "volumeNumber": pub.get("volume"),
            "issueNumber": pub.get("issue"),
            "pagination": pub.get("pages"),
            "publisher": {"@type": "Organization", "name": pub["publisher"]} if pub.get("publisher") else None,
            "license": "https://creativecommons.org/licenses/by/4.0/" if (pub.get("openAccess") or {}).get("license") == "CC BY 4.0" else None,
            "isAccessibleForFree": True if (pub.get("openAccess") or {}).get("status") else None,
            "sameAs": doi_url(pub) or None,
            "identifier": {"@type": "PropertyValue", "propertyID": "DOI", "value": pub["doi"]} if pub.get("doi") else None,
            "url": self.abs_url(f"publications/{pub['id']}/") or None,
        }
        return {k: v for k, v in ld.items() if v}

    # ---- generated pages
    def bundle(self, photo, logo, logo_dark, cv):
        profile = json.loads(json.dumps(self.profile))
        profile["photo"] = photo
        profile["logo"] = logo
        profile["logoDark"] = logo_dark
        profile["cv"] = cv
        site_cfg = {k: profile.get("site", {}).get(k) for k in ("gaMeasurementId", "productionHosts", "url")}
        data = {
            "profile": profile,
            "publications": self.pubs_doc,
            "projects": {"items": self.projects},
            "education": self.education,
            "research": self.research,
            "grants": self.grants,
            "conferences": self.conferences,
            "documents": self.documents,
            "library": {"manuals": [{k: v for k, v in m.items() if k != "source"} for m in self.library.get("manuals", [])],
                        "books": [{**b, **({"pages": i["pages"], "parts": len([n for n in i["toc"] if n.get("children")]), "topics": self.count_topics(i["toc"])} if (i := self.book_info(b)) else {})} for b in self.library.get("books", [])]},
            "i18n": self.i18n,
        }
        stamp = f"/* Generated by tools/build.py on {TODAY}. Edit the JSON files in data/ and run the build again. */\n"
        (DATA / "bundle.js").write_text(stamp + "window.__SITE__=" + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf-8")
        (DATA / "i18n.js").write_text(stamp + "window.__I18N__=" + json.dumps(self.i18n, ensure_ascii=False, separators=(",", ":")) + ";\nwindow.__SITE_CONFIG__=" + json.dumps(site_cfg, ensure_ascii=False) + ";\n", encoding="utf-8")

    def index(self):
        p = self.profile
        title = f'{p.get("name")} — {L(p.get("title"))}'
        desc = f'{p.get("name")}: {L(p.get("headline"))}. ' + ", ".join(a["organization"] for a in p.get("affiliations", []) if a.get("current")) + "."
        items = sorted(self.pubs, key=lambda x: str(x.get("published") or x.get("year")), reverse=True)
        noscript = (f'<noscript><div class="container" style="padding-block:3rem"><h1 class="page-head__title">{e(p.get("name"))}</h1>'
                    f'<p class="page-head__lead">{e(L(p.get("title")))}. {e(L(p.get("headline")))}</p>'
                    + "".join(f"<p style=\"margin-top:1rem;max-width:70ch\">{e(x)}</p>" for x in L(p.get("bio")) or [])
                    + f'<h2 class="section__title" style="margin-top:2.5rem">Publications</h2><ol style="margin-top:1rem;padding-left:1.25rem">'
                    + "".join(f'<li style="margin-top:.6rem"><a href="publications/{e(x["id"])}/">{e(x["title"])}</a>. {e(x.get("journal"))}, {e(x.get("year"))}.</li>' for x in items)
                    + '</ol><h2 class="section__title" style="margin-top:2.5rem">Library</h2><ul style="margin-top:1rem;padding-left:1.25rem">'
                    + "".join(f'<li><a href="manuals/{e(m["slug"])}/">{e(L(m["title"]))}</a></li>' for m in self.library.get("manuals", []))
                    + "".join(f'<li><a href="library/{e(b["slug"])}/">{e(L(b["title"]))}</a></li>' for b in self.library.get("books", []))
                    + (f'</ul><p style="margin-top:2rem">Email: <a href="mailto:{e(p["email"])}">{e(p["email"])}</a></p>' if p.get("email") else "</ul>")
                    + "</div></noscript>")
        body = f'<div id="app" class="app">{noscript}</div>'
        out = self.page(r="", title=title, desc=desc, path="", body=body, page="app", jsonld=self.person_ld(), data_script="data/bundle.js")
        (ROOT / "index.html").write_text(out, encoding="utf-8")

    def breadcrumb(self, r, items):
        lis = []
        for label, href in items:
            if href:
                lis.append(f'<li><a href="{href}">{label}</a></li>')
            else:
                lis.append(f'<li aria-current="page">{label}</li>')
        return f'<nav data-i18n-attr="aria-label:nav.breadcrumb" aria-label="Breadcrumb"><ol class="breadcrumb">{"".join(lis)}</ol></nav>'

    def publication_pages(self):
        base = ROOT / "publications"
        if base.exists():
            for d in base.iterdir():
                if d.is_dir() and (d / "index.html").exists() and d.name not in {p["id"] for p in self.pubs}:
                    shutil.rmtree(d)
        for pub in self.pubs:
            r = "../../"
            authors = ", ".join(
                (f'<span class="author--self">{e(author_short(a))}{"<sup>*</sup>" if a.get("corresponding") else ""}</span>' if a.get("self")
                 else e(author_short(a)) + ("<sup>*</sup>" if a.get("corresponding") else "")) for a in pub.get("authors", []))
            venue = f'<i>{e(pub.get("journal"))}</i>'
            if pub.get("volume"):
                venue += f', {e(pub["volume"])}' + (f'({e(pub["issue"])})' if pub.get("issue") else "")
            elif pub.get("issue"):
                venue += f', {e(pub["issue"])}'
            if pub.get("pages"):
                venue += f', {e(pub["pages"])}'
            s = pub.get("structure") or {}
            oa = pub.get("openAccess") or {}
            meta = [("pubpage.journal", venue)]
            if pub.get("published"):
                meta.append(("pubpage.published", e(pub["published"])))
            else:
                meta.append(("pubpage.published", e(pub.get("year"))))
            if pub.get("doi"):
                meta.append(("DOI", f'<a href="{e(doi_url(pub))}" rel="noopener">{e(pub["doi"])}</a>'))
            if oa.get("status"):
                meta.append(("pubpage.licence", f'{self.ti("pub.openAccess")}{", " + e(oa["license"]) if oa.get("license") else ""}'))
            struct_bits = []
            if s.get("cod"):
                struct_bits.append(f'<a href="https://www.crystallography.net/cod/{e(s["cod"])}.html" rel="noopener">COD {e(s["cod"])}</a>')
            if s.get("ccdc"):
                struct_bits.append(f'<a href="https://www.ccdc.cam.ac.uk/structures/Search?Ccdcid={e(s["ccdc"])}&amp;DatabaseToSearch=Published" rel="noopener">CCDC {e(s["ccdc"])}</a>')
            if struct_bits:
                meta.append(("pubpage.structure", ", ".join(struct_bits)))
            meta_html = "".join(
                f'<dt>{self.ti(k) if k.startswith("pub") else e(k)}</dt><dd>{v}</dd>' for k, v in meta)
            actions = [f'<a class="btn btn--primary" href="{e(doi_url(pub))}" rel="noopener" target="_blank">{icon("external")}{self.ti("pub.publisher")}</a>'] if doi_url(pub) else []
            actions.append(f'<button type="button" class="btn btn--secondary" data-action="copy-cite" data-id="{e(pub["id"])}">{icon("quote")}{self.ti("pub.copyCitation")}</button>')
            actions.append(f'<button type="button" class="btn btn--secondary" data-action="bibtex" data-id="{e(pub["id"])}">{icon("download")}BibTeX</button>')
            actions.append(f'<button type="button" class="btn btn--secondary" data-action="ris" data-id="{e(pub["id"])}">{icon("download")}RIS</button>')
            if s.get("file") or s.get("cod"):
                actions.append(f'<button type="button" class="btn btn--secondary" data-action="view-structure" data-id="{e(pub["id"])}">{icon("cube")}{self.ti("pub.view3d")}</button>')
            summary = pub.get("abstract") or pub.get("summary")
            summary_html = (f'<h2 id="summary">{self.ti("pub.abstract" if pub.get("abstract") else "pub.summary")}</h2><p lang="en">{e(summary)}</p>') if summary else ""
            kw = f'<p class="pub__kw"><strong>{self.ti("pub.keywords")}:</strong> <span lang="en">{e(", ".join(pub.get("keywords", [])))}</span></p>' if pub.get("keywords") else ""
            body = (f'<header class="page-head"><div class="container">'
                    + self.breadcrumb(r, [(self.ti("nav.overview"), f"{r}#home"), (self.ti("docs.publications"), f"{r}#publications"), (e(pub.get("journalShort") or pub.get("journal")) + f" {e(pub.get('year'))}", None)])
                    + f'<h1 class="page-head__title" lang="en" style="font-size:var(--fs-xl);max-width:40ch">{e(pub["title"])}</h1>'
                    + f'<p class="pub__authors" style="margin-top:1rem;font-size:1rem">{authors}</p>'
                    + f'<dl class="article-meta">{meta_html}</dl>'
                    + f'<div class="page-head__actions">{"".join(actions)}</div></div></header>'
                    + f'<div class="container"><div class="prose" style="padding-block:2.5rem 1rem">{summary_html}{kw}'
                    + f'<h2 id="cite">{self.ti("pubpage.cite")}</h2><p lang="en" style="font-size:.95rem">{e(apa(pub))}</p></div></div>'
                    + f'<div class="container view-foot"><a class="back-link" href="{r}#publications">{icon("arrow-left")}{self.ti("pubpage.all")}</a></div>'
                    + f'<script>window.__PUB__={json.dumps(pub, ensure_ascii=False).replace("</", "<" + chr(92) + "/")};</script>')
            title = f'{pub["title"]} — {self.profile.get("name")}'
            desc = (summary or f'{pub["title"]}. {pub.get("journal")}, {pub.get("year")}.')[:300]
            out = self.page(r=r, title=title, desc=desc, path=f"publications/{pub['id']}/", body=body, jsonld=self.article_ld(pub))
            d = base / pub["id"]
            d.mkdir(parents=True, exist_ok=True)
            (d / "index.html").write_text(out, encoding="utf-8")

    def reader_head(self, r, crumbs, kicker, title, lead, badges):
        return (f'<header class="reader-head"><div class="container">{self.breadcrumb(r, crumbs)}'
                f'<p class="reader-head__kicker">{kicker}</p>'
                f'<h1 class="reader-head__title"{l10n_attr(title) if isinstance(title, dict) else ""}>{e(L(title))}</h1>'
                f'<p class="reader-head__lead"{l10n_attr(lead)}>{e(L(lead))}</p>'
                f'<div class="reader-head__meta">{badges}</div></div></header>')

    @staticmethod
    def toc_from(html_text):
        return [(m.group(1), re.sub(r"<[^>]+>", "", m.group(2)).strip(), re.sub(r"<[^>]+>", "", m.group(3)).strip())
                for m in re.finditer(r'<h2 id="([^"]+)">(?:<span class="h-num">([^<]*)</span>)?(.*?)</h2>', html_text, re.S)]

    def manual_pages(self):
        manuals = self.library.get("manuals", [])
        for m in manuals:
            src = ROOT / m["source"]
            if not src.exists():
                warn(f"manual {m['slug']}: source {m['source']} not found")
                continue
            content = re.sub(r"<!--.*?-->\s*", "", src.read_text(encoding="utf-8"), flags=re.S)
            toc = self.toc_from(content)
            r = "../../"
            toc_html = "".join(f'<li><a href="#{e(i)}">{e(n + " " if n else "")}{e(t)}</a></li>' for i, n, t in toc)
            others = "".join(f'<li><a href="{r}manuals/{e(o["slug"])}/"><span{l10n_attr(o["title"])}>{e(L(o["title"]))}</span></a></li>' for o in manuals if o is not m)
            others += "".join(f'<li><a href="{r}library/{e(b["slug"])}/"><span{l10n_attr(b["title"])}>{e(L(b["title"]))}</span></a></li>' for b in self.library.get("books", []))
            badges = (f'<span class="badge">{self.ti("lang." + m.get("lang", "ru"))}</span>'
                      f'<span class="badge num">§ {len(toc)}</span>'
                      + (f'<span class="badge num">{e(m["updated"])}</span>' if m.get("updated") else ""))
            head = self.reader_head(r, [(self.ti("nav.overview"), f"{r}#home"), (self.ti("nav.library"), f"{r}#library"), (f'<span{l10n_attr(m["title"])}>{e(L(m["title"]))}</span>', None)],
                                    e(m.get("software", "")), m["title"], m["description"], badges)
            body = (head + f'<div class="container reader">'
                    f'<nav class="reader__side" data-i18n-attr="aria-label:reader.contents" aria-label="Contents"><button type="button" class="reader__toggle" aria-expanded="false">{self.ti("reader.showContents")}{icon("caret", "nav__caret")}</button>'
                    f'<p class="reader__side-title">{self.ti("reader.contents")}</p><ol class="toc" data-toc>{toc_html}</ol></nav>'
                    f'<article class="reader__main prose" lang="{e(m.get("lang", "ru"))}">{content}</article>'
                    f'<aside class="reader__aside reader__side"><p class="reader__side-title">{self.ti("reader.backToLibrary")}</p><ul class="toc">{others}</ul></aside>'
                    f'</div>')
            title = f'{L(m["title"], m.get("lang", "ru"))} — {self.profile.get("name")}'
            out = self.page(r=r, title=title, desc=L(m["description"], "en"), path=f"manuals/{m['slug']}/", body=body,
                            title_l10n={l: f'{L(m["title"], l)} — {self.profile.get("name")}' for l in LANGS})
            d = ROOT / "manuals" / m["slug"]
            d.mkdir(parents=True, exist_ok=True)
            (d / "index.html").write_text(out, encoding="utf-8")

    # ---- PDF books: a landing page with the full contents and an online reader
    def book_info(self, b):
        f = DATA / "books" / f"{b['slug']}.json"
        if not f.exists():
            warn(f"book {b['slug']}: run tools/prepare_books.py to create data/books/{b['slug']}.json")
            return None
        return json.loads(f.read_text(encoding="utf-8"))

    @staticmethod
    def count_topics(toc):
        return sum(1 + Site.count_topics(n.get("children", [])) for n in toc)

    @staticmethod
    def fmt_size(n):
        return f"{n / 1048576:.1f} MB" if n >= 1048576 else f"{round(n / 1024)} KB"

    def book_toc_side(self, toc, depth=0):
        """Collapsible tree for the reader's side panel."""
        items = []
        for k, n in enumerate(toc):
            kids = n.get("children", [])
            num = f'<span class="bk-toc__num">{e(n["n"])}</span>' if n.get("n") else ""
            link = (f'<a class="bk-toc__link" href="#page={n["p"]}" data-p="{n["p"]}">{num}'
                    f'<span class="bk-toc__t">{e(n["t"])}</span><span class="bk-toc__pg num">{n["p"]}</span></a>')
            if kids:
                items.append(f'<li class="bk-toc__item bk-toc__item--l{depth}" data-p="{n["p"]}"><div class="bk-toc__row">'
                             f'<button type="button" class="bk-toc__exp" aria-expanded="false" tabindex="-1" aria-hidden="true">{icon("chev-right")}</button>{link}</div>'
                             f'<ol class="bk-toc__sub" hidden>{self.book_toc_side(kids, depth + 1)}</ol></li>')
            else:
                items.append(f'<li class="bk-toc__item bk-toc__item--l{depth}" data-p="{n["p"]}"><div class="bk-toc__row"><span class="bk-toc__sp"></span>{link}</div></li>')
        return "".join(items)

    def book_pages(self):
        books = self.library.get("books", [])
        for b in books:
            info = self.book_info(b)
            if not info:
                continue
            lang = b.get("lang", "ru")
            slug = b["slug"]
            toc = info["toc"]
            total = info["pages"]
            bdir = ROOT / "library" / slug
            bdir.mkdir(parents=True, exist_ok=True)
            pdf_name = Path(b["pdf"]).name
            code_name = Path(b["code"]).name if b.get("code") and (ROOT / b["code"]).exists() else None
            parts = [n for n in toc if n.get("children")]
            loose = [n for n in toc if not n.get("children")]
            topics = self.count_topics(toc)
            title_l = lambda l: f'{L(b["title"], l)} — {self.profile.get("name")}'
            t_span = f'<span{l10n_attr(b["title"])}>{e(L(b["title"]))}</span>'

            # ---------- landing page
            r = "../../"
            ends = [n["p"] for n in toc[1:]] + [total + 1]
            def rng(i):
                a, z = toc[i]["p"], max(toc[i]["p"], ends[i] - 1)
                return f'{a}–{z}' if z > a else f'{a}'
            chips = "".join(f'<li><a class="book-chip" href="#part-{toc.index(n) + 1}" title="{e(n["t"])}">{e(n.get("n") or "")}{"" if n.get("n") else e(n["t"])}</a></li>' for n in parts)
            loose_html = "".join(
                f'<li><a class="book-start__card" href="read/#page={n["p"]}" data-topic><span class="book-start__t">{e(n["t"])}</span>'
                f'<span class="book-start__p num">{self.ti("book.p")} {n["p"]}</span></a></li>' for n in loose)
            part_html = []
            for n in parts:
                i = toc.index(n)
                chs = []
                for c in n["children"]:
                    secs = c.get("children", [])
                    sec_html = ("<ul class=\"book-secs\">" + "".join(
                        f'<li data-topic><a href="read/#page={s["p"]}">{e(s["t"])}</a></li>' for s in secs) + "</ul>") if secs else ""
                    num = f'<span class="book-ch__num num">{e(c["n"])}</span>' if c.get("n") else '<span class="book-ch__num"></span>'
                    chs.append(f'<li class="book-ch" data-topic><a class="book-ch__link" href="read/#page={c["p"]}">{num}'
                               f'<span class="book-ch__t">{e(c["t"])}</span><span class="book-ch__p num">{c["p"]}</span></a>{sec_html}</li>')
                pnum = f'<span class="book-part__num">{e(n["n"])}</span>' if n.get("n") else ""
                part_html.append(
                    f'<section class="book-part" id="part-{i + 1}" data-part>'
                    f'<header class="book-part__head">{pnum}<div class="book-part__titles"><h3 class="book-part__title"><a href="read/#page={n["p"]}">{e(n["t"])}</a></h3>'
                    f'<p class="book-part__meta num">{self.ti("book.p")} {rng(i)}</p></div></header>'
                    f'<ol class="book-chapters">{"".join(chs)}</ol></section>')
            others = "".join(
                f'<li><a class="book-other" href="{r}library/{e(o["slug"])}/"><img src="{r}library/{e(o["slug"])}/cover.webp" width="840" height="1188" alt="" loading="lazy" decoding="async">'
                f'<span class="book-other__t"{l10n_attr(o["title"])}>{e(L(o["title"]))}</span></a></li>' for o in books if o is not b)
            others += "".join(
                f'<li><a class="book-other book-other--manual" href="{r}manuals/{e(m["slug"])}/"><span class="book-other__icon">{icon("terminal")}</span>'
                f'<span class="book-other__t"{l10n_attr(m["title"])}>{e(L(m["title"]))}</span></a></li>' for m in self.library.get("manuals", []))
            facts = (f'<li><strong class="num">{total}</strong><span>{self.ti("lib.pages")}</span></li>'
                     + (f'<li><strong class="num">{len(parts)}</strong><span>{self.ti("lib.parts")}</span></li>' if parts else "")
                     + f'<li><strong class="num">{topics}</strong><span>{self.ti("lib.topics")}</span></li>'
                     + f'<li><strong class="num">{e(self.fmt_size(info["bytes"]))}</strong><span>PDF</span></li>')
            actions = (f'<a class="btn btn--primary btn--lg" href="read/">{icon("book")}{self.ti("book.readOnline")}</a>'
                       f'<a class="btn btn--secondary btn--lg" href="{e(pdf_name)}" download>{icon("download")}{self.ti("book.download")}</a>'
                       + (f'<a class="btn btn--ghost btn--lg" href="{e(code_name)}" download>{icon("code")}{self.ti("book.code")}</a>' if code_name else ""))
            hero = (f'<section class="book-hero"><div class="container book-hero__grid">'
                    f'<div class="book-hero__text">'
                    + self.breadcrumb(r, [(self.ti("nav.overview"), f"{r}#home"), (self.ti("nav.library"), f"{r}#library"), (t_span, None)])
                    + f'<p class="eyebrow eyebrow--plain">{self.ti("lib.book")} · PDF · {self.ti("lang." + lang)}</p>'
                    f'<h1 class="book-hero__title"{l10n_attr(b["title"])}>{e(L(b["title"]))}</h1>'
                    + (f'<p class="book-hero__subtitle"{l10n_attr(b["subtitle"])}>{e(L(b["subtitle"]))}</p>' if b.get("subtitle") else "")
                    + f'<p class="book-hero__lead"{l10n_attr(b["description"])}>{e(L(b["description"]))}</p>'
                    f'<ul class="book-facts">{facts}</ul>'
                    f'<div class="book-hero__actions">{actions}</div>'
                    f'<a class="book-continue" href="read/" data-book-continue="{e(slug)}" hidden>{icon("arrow-right")}<span data-i18n-n="book.continue"></span></a>'
                    f'</div>'
                    f'<a class="book-cover" href="read/" aria-hidden="true" tabindex="-1"><img src="cover.webp" width="840" height="1188" alt="" fetchpriority="high" decoding="async"></a>'
                    f'</div></section>')
            body = (hero
                    + f'<div class="container book-layout">'
                    f'<div class="book-main">'
                    f'<header class="book-contents-head"><div><h2 class="section__title">{self.ti("book.contents")}</h2><p class="section__lead">{self.ti("book.contentsLead")}</p></div>'
                    f'<label class="book-filter"><span class="sr-only">{self.ti("book.filter")}</span>{icon("search")}<input class="input" type="search" data-book-filter data-i18n-attr="placeholder:book.filter" placeholder="{e(self.tr("book.filter"))}" autocomplete="off"></label></header>'
                    + (f'<nav class="book-chips" aria-label="Parts"><ol>{chips}</ol></nav>' if len(parts) > 2 else "")
                    + (f'<ul class="book-start" lang="{e(lang)}">{loose_html}</ul>' if loose else "")
                    + f'<div class="book-parts" lang="{e(lang)}">{"".join(part_html)}</div>'
                    f'<p class="book-empty" data-book-empty hidden>{self.ti("book.noTopics")}</p>'
                    f'</div>'
                    f'<aside class="book-aside"><div class="book-aside__box"><p class="book-aside__title">{self.ti("book.howto")}</p><p class="book-aside__text">{self.ti("book.howtoText")}</p></div>'
                    f'<div class="book-aside__box"><p class="book-aside__title">{self.ti("book.otherBooks")}</p><ul class="book-others">{others}</ul></div></aside>'
                    f'</div>')
            ld = {"@context": "https://schema.org", "@type": "Book", "name": L(b["title"], lang), "inLanguage": lang,
                  "author": {"@type": "Person", "name": self.profile.get("name")}, "numberOfPages": total,
                  "bookFormat": "https://schema.org/EBook", "url": self.abs_url(f"library/{slug}/") or None,
                  "image": self.abs_url(f"library/{slug}/cover.webp") or None, "description": L(b["description"], lang),
                  "encoding": {"@type": "MediaObject", "encodingFormat": "application/pdf", "contentUrl": self.abs_url(b["pdf"]) or None}}
            ld = {k: v for k, v in ld.items() if v}
            og = f'<meta property="og:image" content="{e(self.abs_url(f"library/{slug}/cover.webp"))}">' if self.url else ""
            out = self.page(r=r, title=title_l(lang), desc=L(b["description"], lang), path=f"library/{slug}/", body=body, page="book",
                            jsonld=ld, title_l10n={l: title_l(l) for l in LANGS}, extra_head=og)
            (bdir / "index.html").write_text(out, encoding="utf-8")

            # ---------- reader
            r = "../../../"
            side = self.book_toc_side(toc)
            bar = (f'<div class="bk-bar">'
                   f'<button type="button" class="bk-btn bk-side-toggle" aria-controls="bk-side" aria-expanded="true" data-i18n-attr="aria-label:book.menu;title:book.menu" aria-label="Contents">{icon("list")}</button>'
                   f'<a class="bk-bar__title" href="../" data-i18n-attr="title:book.about" title="About the book">{icon("arrow-left")}<span{l10n_attr(b["title"])}>{e(L(b["title"]))}</span></a>'
                   f'<div class="bk-bar__nav">'
                   f'<button type="button" class="bk-btn" data-bk="prev" data-i18n-attr="aria-label:book.prevPage;title:book.prevPage" aria-label="Previous page">{icon("chev-left")}</button>'
                   f'<label class="bk-pageno"><span class="sr-only">{self.ti("book.page")}</span><input class="bk-pageno__input num" data-bk="page" inputmode="numeric" pattern="[0-9]*" value="1" size="3" autocomplete="off"><span class="bk-pageno__total num">/ {total}</span></label>'
                   f'<button type="button" class="bk-btn" data-bk="next" data-i18n-attr="aria-label:book.nextPage;title:book.nextPage" aria-label="Next page">{icon("chev-right")}</button></div>'
                   f'<div class="bk-bar__tools">'
                   f'<button type="button" class="bk-btn" data-bk="zoom-out" data-i18n-attr="aria-label:book.zoomOut;title:book.zoomOut" aria-label="Zoom out">{icon("minus")}</button>'
                   f'<button type="button" class="bk-btn bk-zoom" data-bk="fit" data-i18n-attr="title:book.fit" title="Fit to width"><span class="num" data-bk-zoom>100%</span></button>'
                   f'<button type="button" class="bk-btn" data-bk="zoom-in" data-i18n-attr="aria-label:book.zoomIn;title:book.zoomIn" aria-label="Zoom in">{icon("plus")}</button>'
                   f'<button type="button" class="bk-btn bk-hide-sm" data-bk="dark" aria-pressed="false" data-i18n-attr="aria-label:book.darkPages;title:book.darkPages" aria-label="Dark pages">{icon("contrast")}</button>'
                   f'<a class="bk-btn bk-btn--accent" href="../{e(pdf_name)}" download data-i18n-attr="aria-label:book.download;title:book.download" aria-label="Download PDF">{icon("download")}</a>'
                   f'</div></div>')
            sidebar = (f'<aside class="bk-side" id="bk-side">'
                       f'<div class="bk-tabs" role="tablist">'
                       f'<button type="button" role="tab" class="bk-tab" aria-selected="true" data-tab="toc">{icon("list")}{self.ti("book.contents")}</button>'
                       f'<button type="button" role="tab" class="bk-tab" aria-selected="false" data-tab="search">{icon("search")}{self.ti("book.search")}</button></div>'
                       f'<div class="bk-panel" data-panel="toc"><label class="bk-field">{icon("search")}<input type="search" data-bk="filter" data-i18n-attr="placeholder:book.filter" placeholder="{e(self.tr("book.filter"))}" autocomplete="off"></label>'
                       f'<ol class="bk-toc" lang="{e(lang)}">{side}</ol><p class="bk-note" data-bk="toc-empty" hidden>{self.ti("book.noTopics")}</p></div>'
                       f'<div class="bk-panel" data-panel="search" hidden><form class="bk-field" data-bk="search-form" role="search">{icon("search")}<input type="search" data-bk="search" data-i18n-attr="placeholder:book.searchPh" placeholder="{e(self.tr("book.searchPh"))}" autocomplete="off" lang="{e(lang)}"></form>'
                       f'<p class="bk-note" data-bk="search-status" aria-live="polite"></p><ol class="bk-results" lang="{e(lang)}" data-bk="results"></ol></div>'
                       + (f'<div class="bk-side__foot"><a class="bk-side__dl" href="../{e(code_name)}" download>{icon("code")}{self.ti("book.code")}</a></div>' if code_name else "")
                       + f'</aside>')
            reader = (f'<div class="bk" id="bk" data-slug="{e(slug)}" data-pdf="../{e(pdf_name)}" data-pages="{total}" data-search="../search.json">'
                      f'{bar}<div class="bk-body">{sidebar}<div class="bk-scrim" data-bk="scrim" hidden></div>'
                      f'<div class="bk-view" data-bk="view" tabindex="0"><div class="bk-pages" data-bk="pages"></div>'
                      f'<div class="bk-status" data-bk="status"><span class="bk-spinner"></span>{self.ti("book.loading")}</div></div></div></div>'
                      f'<noscript><p class="container" style="padding:2rem 0"><a href="../{e(pdf_name)}">{e(L(b["title"], lang))} (PDF)</a></p></noscript>')
            rd = bdir / "read"
            rd.mkdir(parents=True, exist_ok=True)
            out = self.page(r=r, title=title_l(lang), desc=L(b["description"], lang), path=f"library/{slug}/read/", body=reader, page="book-read",
                            title_l10n={l: title_l(l) for l in LANGS}, footer=False,
                            scripts_after=f'\n<script type="module" src="{r}assets/js/book-reader.js"></script>',
                            extra_head=f'<link rel="modulepreload" href="{r}assets/vendor/pdfjs/pdf.min.mjs">')
            (rd / "index.html").write_text(out, encoding="utf-8")

    def privacy_page(self):
        p = self.profile
        email = p.get("email", "")
        ga = p.get("site", {}).get("gaMeasurementId")
        texts = {
            "en": f"""<h2 id="p1">What this site stores</h2><p>The site itself sets no cookies. Your browser keeps two preferences in local storage: the interface language and the light or dark theme. They never leave your device.</p>
<h2 id="p2">Analytics</h2><p>{'The site uses Google Analytics 4 to count visits and see which pages are read. Google receives the address of the page, the referring page, your browser and device type and an approximate location derived from your IP address. Google Analytics 4 does not log or store IP addresses. The data are used only to improve the site.' if ga else 'The site does not use analytics.'}</p>
<p>You can block analytics with your browser’s tracking protection, a content blocker or <a href="https://tools.google.com/dlpage/gaoptout">Google’s opt-out add-on</a>. The site works the same without it.</p>
<h2 id="p3">Email</h2><p>If you write to {e(email)}, your message is used only to reply to you.</p>
<h2 id="p4">External links</h2><p>Links to publishers, databases and profile services lead to sites with their own privacy policies.</p>""",
            "ru": f"""<h2 id="p1-ru">Что хранит сайт</h2><p>Сам сайт не устанавливает cookie. Браузер сохраняет в локальном хранилище две настройки: язык интерфейса и светлую или тёмную тему. Они не покидают ваше устройство.</p>
<h2 id="p2-ru">Аналитика</h2><p>{'Сайт использует Google Analytics 4, чтобы считать посещения и понимать, какие страницы читают. Google получает адрес страницы, источник перехода, тип браузера и устройства и примерное местоположение, определённое по IP-адресу. Google Analytics 4 не записывает и не хранит IP-адреса. Данные используются только для улучшения сайта.' if ga else 'Сайт не использует аналитику.'}</p>
<p>Аналитику можно заблокировать защитой от отслеживания в браузере, блокировщиком контента или <a href="https://tools.google.com/dlpage/gaoptout">расширением Google для отказа</a>. Сайт работает так же и без неё.</p>
<h2 id="p3-ru">Электронная почта</h2><p>Если вы напишете на {e(email)}, письмо будет использовано только для ответа вам.</p>
<h2 id="p4-ru">Внешние ссылки</h2><p>Ссылки на издателей, базы данных и сервисы профилей ведут на сайты с собственными политиками конфиденциальности.</p>""",
            "uz": f"""<h2 id="p1-uz">Sayt nimani saqlaydi</h2><p>Saytning o‘zi cookie o‘rnatmaydi. Brauzer mahalliy xotirada ikki sozlamani saqlaydi: interfeys tili va yorug‘ yoki qorong‘i mavzu. Ular qurilmangizdan tashqariga chiqmaydi.</p>
<h2 id="p2-uz">Analitika</h2><p>{'Sayt tashriflarni sanash va qaysi sahifalar o‘qilishini bilish uchun Google Analytics 4 dan foydalanadi. Google sahifa manzili, o‘tish manbai, brauzer va qurilma turi hamda IP-manzil asosida aniqlangan taxminiy joylashuvni oladi. Google Analytics 4 IP-manzillarni yozmaydi va saqlamaydi. Ma’lumotlar faqat saytni yaxshilash uchun ishlatiladi.' if ga else 'Sayt analitikadan foydalanmaydi.'}</p>
<p>Analitikani brauzerdagi kuzatuvdan himoya, kontent blokirovkachisi yoki <a href="https://tools.google.com/dlpage/gaoptout">Google ning rad etish kengaytmasi</a> bilan bloklash mumkin. Sayt usiz ham xuddi shunday ishlaydi.</p>
<h2 id="p3-uz">Elektron pochta</h2><p>Agar {e(email)} manziliga yozsangiz, xatingiz faqat sizga javob berish uchun ishlatiladi.</p>
<h2 id="p4-uz">Tashqi havolalar</h2><p>Nashriyotlar, ma’lumotlar bazalari va profil xizmatlariga havolalar o‘z maxfiylik siyosatiga ega saytlarga olib boradi.</p>""",
        }
        titles = {"en": "Privacy", "ru": "Конфиденциальность", "uz": "Maxfiylik"}
        r = "../"
        blocks = "".join(f'<div data-lang-only="{l}" lang="{l if l != "uz" else "uz-Latn"}"{"" if l == "en" else " hidden"}>{texts[l]}</div>' for l in LANGS)
        body = (f'<header class="page-head"><div class="container">{self.breadcrumb(r, [(self.ti("nav.overview"), f"{r}#home"), (self.ti("footer.privacy"), None)])}'
                f'<h1 class="page-head__title">{self.ti("footer.privacy")}</h1><p class="page-head__lead"><time datetime="{TODAY}">{TODAY}</time></p></div></header>'
                f'<div class="container"><div class="prose" style="padding-block:2.5rem 4rem">{blocks}</div></div>')
        out = self.page(r=r, title=f'Privacy — {p.get("name")}', desc="How this website handles data: local preferences, Google Analytics and email.", path="privacy/", body=body,
                        title_l10n={l: f'{titles[l]} — {p.get("name")}' for l in LANGS})
        d = ROOT / "privacy"
        d.mkdir(exist_ok=True)
        (d / "index.html").write_text(out, encoding="utf-8")

    # ---- private, password-protected documents (vault/)
    def vault_page(self):
        def tx(en, ru, uz, tag="span", cls="", extra=""):
            c = f' class="{cls}"' if cls else ""
            return f'<{tag}{c}{extra}{l10n_attr({"en": en, "ru": ru, "uz": uz})}>{e(en)}</{tag}>'
        msgs = {
            "en": {"wrong": "Wrong password.", "working": "Checking…", "empty": "No encrypted documents yet. Run python tools/encrypt_private.py on your computer.",
                   "open": "Open", "download": "Download", "opening": "Decrypting…", "nocrypto": "This browser cannot decrypt here. Open the page over https:// or from http://localhost.", "failed": "Could not decrypt this file."},
            "ru": {"wrong": "Неверный пароль.", "working": "Проверяю…", "empty": "Зашифрованных документов пока нет. Запустите на компьютере python tools/encrypt_private.py.",
                   "open": "Открыть", "download": "Скачать", "opening": "Расшифровываю…", "nocrypto": "Этот браузер не может расшифровать здесь. Откройте страницу по https:// или через http://localhost.", "failed": "Не удалось расшифровать файл."},
            "uz": {"wrong": "Parol noto‘g‘ri.", "working": "Tekshirilmoqda…", "empty": "Hozircha shifrlangan hujjatlar yo‘q. Kompyuterda python tools/encrypt_private.py ni ishga tushiring.",
                   "open": "Ochish", "download": "Yuklab olish", "opening": "Shifr ochilmoqda…", "nocrypto": "Bu brauzer bu yerda shifrni ocha olmaydi. Sahifani https:// yoki http://localhost orqali oching.", "failed": "Faylni ochib bo‘lmadi."},
        }
        script = r"""<script>
(function(){
  var M=__MSGS__, KEY=null, CFG=null;
  var $=function(s){return document.querySelector(s)};
  function lang(){var l=(document.documentElement.lang||'en').slice(0,2);return M[l]?l:'en'}
  function m(k){return M[lang()][k]}
  function pick(v){if(!v)return'';if(typeof v==='string')return v;return v[lang()]||v.en||''}
  function b64(s){var b=atob(s),u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);return u}
  function kb(n){return n>1048576?(n/1048576).toFixed(1)+' MB':Math.max(1,Math.round(n/1024))+' KB'}
  function status(t,bad){var s=$('#vault-status');s.textContent=t||'';s.classList.toggle('vault__status--bad',!!bad)}
  async function fetchBin(name){var r=await fetch(name,{cache:'no-store'});if(!r.ok)throw new Error('http');return new Uint8Array(await r.arrayBuffer())}
  async function dec(buf){return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:buf.slice(0,12)},KEY,buf.slice(12)))}
  var DOCS=[];
  function render(){
    var ul=$('#vault-list');ul.innerHTML='';
    DOCS.forEach(function(d,i){
      var li=document.createElement('li');li.className='entry';
      li.innerHTML='<div class="entry__when">'+kb(d.size)+'</div><div><h3 class="entry__title"></h3><p class="entry__sub"></p><div class="entry__links"><button type="button" class="btn btn--primary btn--sm" data-act="open" data-i="'+i+'"></button><button type="button" class="btn btn--secondary btn--sm" data-act="download" data-i="'+i+'"></button></div></div>';
      li.querySelector('.entry__title').textContent=pick(d.title)||d.name;
      li.querySelector('.entry__sub').textContent=pick(d.note);
      li.querySelector('[data-act=open]').textContent=m('open');
      li.querySelector('[data-act=download]').textContent=m('download');
      ul.appendChild(li);
    });
  }
  async function unlock(ev){
    ev.preventDefault();
    if(!(window.crypto&&crypto.subtle)){status(m('nocrypto'),true);return}
    var pw=$('#vault-pw').value;if(!pw)return;
    status(m('working'));$('#vault-submit').disabled=true;
    try{
      if(!CFG){var r=await fetch('vault.json',{cache:'no-store'});if(!r.ok){status(m('empty'),true);return}CFG=await r.json()}
      var base=await crypto.subtle.importKey('raw',new TextEncoder().encode(pw),'PBKDF2',false,['deriveKey']);
      KEY=await crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt:b64(CFG.salt),iterations:CFG.iterations},base,{name:'AES-GCM',length:256},false,['decrypt']);
      var man=JSON.parse(new TextDecoder().decode(await dec(await fetchBin(CFG.manifest))));
      DOCS=man.documents||[];
      $('#vault-pw').value='';status('');
      $('#vault-login').hidden=true;$('#vault-content').hidden=false;render();
      $('#vault-content h2').focus();
    }catch(e){KEY=null;status(m('wrong'),true)}
    finally{$('#vault-submit').disabled=false}
  }
  async function act(ev){
    var b=ev.target.closest('button[data-act]');if(!b)return;
    var d=DOCS[+b.dataset.i];var win=null;
    if(b.dataset.act==='open')win=window.open('','_blank');
    status(m('opening'));
    try{
      var blob=new Blob([await dec(await fetchBin(d.blob))],{type:d.type||'application/pdf'});
      var url=URL.createObjectURL(blob);
      if(win){win.location.href=url}
      else{var a=document.createElement('a');a.href=url;a.download=d.name;document.body.appendChild(a);a.click();a.remove()}
      setTimeout(function(){URL.revokeObjectURL(url)},120000);status('');
    }catch(e){if(win)win.close();status(m('failed'),true)}
  }
  function lock(){KEY=null;DOCS=[];$('#vault-list').innerHTML='';$('#vault-content').hidden=true;$('#vault-login').hidden=false;$('#vault-pw').focus()}
  document.addEventListener('DOMContentLoaded',function(){
    $('#vault-form').addEventListener('submit',unlock);
    $('#vault-list').addEventListener('click',act);
    $('#vault-lock').addEventListener('click',lock);
    new MutationObserver(function(){if(DOCS.length)render()}).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
  });
})();
</script>""".replace("__MSGS__", json.dumps(msgs, ensure_ascii=False))
        style = """<style>
.vault{padding-block:2.5rem 4rem;max-width:44rem}
.vault__card{border:1px solid var(--c-border);border-radius:14px;padding:clamp(1.25rem,3vw,2rem);background:var(--c-bg-2)}
.vault__row{display:flex;gap:.75rem;flex-wrap:wrap;align-items:flex-end}
.vault__row .field{flex:1 1 16rem;margin:0}
.vault__status{min-height:1.5em;margin:.75rem 0 0;color:var(--c-text-2)}
.vault__status--bad{color:#B3261E}
[data-theme=dark] .vault__status--bad{color:#F2B8B5}
.vault__note{color:var(--c-text-2);font-size:.92rem;margin-top:1rem}
.vault__head{display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap;margin-bottom:1rem}
.vault__head h2{margin:0}
</style>"""
        r = "../"
        body = (
            f'<header class="page-head"><div class="container">'
            f'<h1 class="page-head__title">{tx("Private documents", "Личные документы", "Shaxsiy hujjatlar")}</h1>'
            f'<p class="page-head__lead">{tx("Encrypted. Opens only with the owner’s password.", "Зашифровано. Открывается только паролем владельца.", "Shifrlangan. Faqat egasining paroli bilan ochiladi.")}</p></div></header>'
            f'<div class="container"><div class="vault">'
            f'<section id="vault-login" class="vault__card"><form id="vault-form" autocomplete="off">'
            f'<div class="vault__row"><label class="field"><span class="field__label">{tx("Password", "Пароль", "Parol")}</span>'
            f'<input id="vault-pw" class="input" type="password" autocomplete="current-password" required></label>'
            f'<button id="vault-submit" class="btn btn--primary" type="submit">{tx("Unlock", "Открыть", "Ochish")}</button></div>'
            f'<p id="vault-status" class="vault__status" role="status" aria-live="polite"></p></form>'
            f'<p class="vault__note">{tx("Decryption happens in your browser. The password is never sent anywhere.", "Расшифровка идёт прямо в браузере. Пароль никуда не отправляется.", "Shifr brauzerning o‘zida ochiladi. Parol hech qayerga yuborilmaydi.")}</p></section>'
            f'<section id="vault-content" hidden><div class="vault__head"><h2 tabindex="-1">{tx("Documents", "Документы", "Hujjatlar")}</h2>'
            f'<button id="vault-lock" type="button" class="btn btn--secondary btn--sm">{tx("Lock", "Закрыть", "Yopish")}</button></div>'
            f'<ul id="vault-list" class="entries"></ul></section>'
            f'</div></div>{script}')
        out = self.page(r=r, title=f'Private — {self.profile.get("name")}', desc="Private area.", path="vault/", body=body, noindex=True,
                        extra_head='<meta name="referrer" content="no-referrer">' + style)
        out = out.replace('<link rel="canonical"', '<link rel="x-no-canonical"')
        d = ROOT / "vault"
        d.mkdir(exist_ok=True)
        (d / "index.html").write_text(out, encoding="utf-8")

    def not_found_page(self):
        base_path = "/"
        if self.url:
            base_path = "/" + self.url.split("://", 1)[1].split("/", 1)[1] if "/" in self.url.split("://", 1)[1] else "/"
        body = (f'<div class="container notfound"><h1>{self.ti("notFound.title")}</h1><p>{self.ti("notFound.text")}</p>'
                f'<a class="btn btn--primary" href="#home">{self.ti("nav.backToOverview")}</a></div>')
        out = self.page(r="", title=f'Page not found — {self.profile.get("name")}', desc="Page not found.", path="404.html", body=body, noindex=True,
                        extra_head=f'<base href="{e(base_path)}">')
        (ROOT / "404.html").write_text(out, encoding="utf-8")

    def seo_files(self):
        robots = "User-agent: *\nAllow: /\nDisallow: /tools/\nDisallow: /content/\n"
        if self.url:
            robots += f"\nSitemap: {self.url}sitemap.xml\n"
        (ROOT / "robots.txt").write_text(robots, encoding="utf-8")
        sm = ROOT / "sitemap.xml"
        if not self.url:
            if sm.exists():
                sm.unlink()
            warn("No site URL yet: canonical links, Open Graph URLs and sitemap.xml are skipped. Run with --site-url https://your-domain/")
            return
        urls = [("", TODAY, "1.0"), ("privacy/", TODAY, "0.2")]
        urls += [(f"manuals/{m['slug']}/", m.get("updated", TODAY), "0.8") for m in self.library.get("manuals", [])]
        for b in self.library.get("books", []):
            urls.append((f"library/{b['slug']}/", b.get("updated", TODAY), "0.8"))
            urls.append((b["pdf"], b.get("updated", TODAY), "0.6"))
        urls += [(f"publications/{p['id']}/", p.get("published") or TODAY, "0.8") for p in self.pubs]
        if (ROOT / "documents" / "CV.pdf").exists():
            urls.append(("documents/CV.pdf", (self.profile.get("cv") or {}).get("updated") or TODAY, "0.5"))
        xml = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
        for path, mod, prio in urls:
            xml.append(f"  <url><loc>{e(self.url + path)}</loc><lastmod>{mod[:10]}</lastmod><priority>{prio}</priority></url>")
        xml.append("</urlset>")
        sm.write_text("\n".join(xml) + "\n", encoding="utf-8")

    # ---- run
    def run(self):
        print("Building the site…")
        validate(self.pubs)
        if self.args.fetch_cif:
            fetch_cifs(self.pubs)
        if self.args.check_orcid:
            check_orcid(self.profile, self.pubs)
        attach_structures(self.pubs)
        photo = prepare_photo(self.profile)
        logo = prepare_logo(self.profile)
        logo_dark = prepare_logo(self.profile, dark=True)
        cv = prepare_cv(self.profile)
        prepare_favicon(logo)
        self.profile["photo"], self.profile["logo"], self.profile["logoDark"], self.profile["cv"] = photo, logo, logo_dark, cv
        if self.url:
            self.profile["site"]["url"] = self.url
        self.bundle(photo, logo, logo_dark, cv)
        self.index()
        self.publication_pages()
        self.manual_pages()
        self.book_pages()
        self.privacy_page()
        self.vault_page()
        self.not_found_page()
        self.seo_files()
        print(f"  publications: {len(self.pubs)} pages")
        print(f"  manuals: {len(self.library.get('manuals', []))}, books: {len(self.library.get('books', []))}")
        print(f"  photo: {'yes' if photo else 'not yet (add assets/images/profile.jpg)'}; logo: {'yes' if logo else 'not yet (add assets/logos/logo.svg)'}; CV: {'yes' if cv else 'no'}")
        for w in WARNINGS:
            print(f"  note: {w}")
        print("Done.")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--site-url", help="production address, e.g. https://example.org/ (stored only for this build; put it in data/profile.json → site.url to keep it)")
    ap.add_argument("--fetch-cif", action="store_true", help="download CIF files from the Crystallography Open Database for publications with a COD id")
    ap.add_argument("--check-orcid", action="store_true", help="compare the ORCID record with data/publications.json")
    Site(ap.parse_args()).run()


if __name__ == "__main__":
    main()
