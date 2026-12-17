#!/usr/bin/env python3
"""Prepare the PDF books of the library for the website.

    pip install pymupdf pillow
    python tools/prepare_books.py

For every book in data/library.json that has a "pdf" field this script reads
the PDF and writes
  data/books/<slug>.json      table of contents (parts, chapters, sections) and page count
  library/<slug>/search.json  page texts for the in-book search
  library/<slug>/cover.webp   cover image (only if there is none yet)
Run it again only after replacing a PDF. tools/build.py then builds the pages.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

try:
    import pymupdf
except ImportError:
    sys.exit("PyMuPDF is required:  pip install pymupdf pillow")

ROOT = Path(__file__).resolve().parent.parent


def clean(title: str) -> str:
    title = title.replace("dopcol", "")
    return re.sub(r"\s+", " ", title).strip()


NUM = re.compile(r"^((?:\d+|[A-ZА-Я])(?:\.\d+)*)\s+(.*)$")
ROMAN = re.compile(r"^([IVXL]+)\s+(.*)$")


def heading_number(doc, title, page):
    """Find the printed number of a heading ("9.7", "A.2") on its page."""
    key = title.replace(" ", "")

    def same(text):
        text = text.replace(" ", "").rstrip("⋆*")
        return text == key or (len(text) >= 14 and key.startswith(text))
    lines = ["".join(s["text"] for s in line["spans"]).strip()
             for block in doc[page - 1].get_text("dict")["blocks"] for line in block.get("lines", [])]
    for i, text in enumerate(lines):
        m = NUM.match(text)
        if m and same(m.group(2)):
            return m.group(1)
        m = re.match(r"^(?:ПРИЛОЖЕНИЕ|ГЛАВА)\s+([A-Z])$", text)
        if m and i + 1 < len(lines) and same(lines[i + 1]):
            return m.group(1)
    return None


def number(nodes, doc):
    for n in nodes:
        m = ROMAN.match(n["t"])
        if m:
            n["n"], n["t"] = m.group(1), m.group(2)
        else:
            found = heading_number(doc, n["t"], n["p"])
            if found:
                n["n"] = found
        number(n.get("children", []), doc)
        kids = [c["n"] for c in n.get("children", []) if "." in c.get("n", "")]
        if kids and ("n" not in n or n["n"] == kids[0]):
            n["n"] = kids[0].rsplit(".", 1)[0]


def fill_gaps(nodes, parent=None):
    """A heading split over lines may hide its number: infer it from its neighbours."""
    if parent and not ROMAN.match(parent + " x") and parent != "Приложения":
        for i, n in enumerate(nodes):
            if n.get("n"):
                continue
            prev = nodes[i - 1].get("n", "") if i else f"{parent}.0"
            if not prev.startswith(parent + ".") or not prev.rsplit(".", 1)[1].isdigit():
                continue
            guess = f"{parent}.{int(prev.rsplit('.', 1)[1]) + 1}"
            nxt = nodes[i + 1].get("n") if i + 1 < len(nodes) else None
            if nxt in (None, f"{parent}.{int(guess.rsplit('.', 1)[1]) + 1}"):
                n["n"] = guess
    for n in nodes:
        fill_gaps(n.get("children", []), n.get("n"))


def split_appendices(toc):
    """Lettered chapters (A, B, …) at the end of the last part become their own group."""
    if not toc or not toc[-1].get("children"):
        return toc
    kids = toc[-1]["children"]
    first = next((i for i, c in enumerate(kids) if re.fullmatch(r"[A-Z]", c.get("n", ""))), None)
    if first is None:
        return toc
    toc[-1]["children"], rest = kids[:first], kids[first:]
    toc.append({"t": "Приложения", "p": rest[0]["p"], "group": "appendix", "children": rest})
    return toc


def tree(toc, doc=None):
    root = {"children": []}
    stack = [(0, root)]
    for lvl, title, page in toc:
        node = {"t": clean(title), "p": page, "children": []}
        while stack and stack[-1][0] >= lvl:
            stack.pop()
        stack[-1][1]["children"].append(node)
        stack.append((lvl, node))

    def strip(n):
        if not n["children"]:
            n.pop("children")
        else:
            for c in n["children"]:
                strip(c)
        return n
    out = [strip(n) for n in root["children"]]
    if doc is not None:
        number(out, doc)
        fill_gaps(out)
        out = split_appendices(out)
    return out


def page_text(page) -> str:
    t = page.get_text("text")
    t = t.replace("\u00ad", "")
    t = re.sub(r"-\n(?=[a-zа-яё])", "", t)
    return re.sub(r"\s+", " ", t).strip()


def main():
    lib = json.loads((ROOT / "data" / "library.json").read_text(encoding="utf-8"))
    (ROOT / "data" / "books").mkdir(parents=True, exist_ok=True)
    for b in lib.get("books", []):
        if not b.get("pdf"):
            continue
        pdf = ROOT / b["pdf"]
        doc = pymupdf.open(pdf)
        info = {"slug": b["slug"], "pages": len(doc), "bytes": pdf.stat().st_size, "toc": tree(doc.get_toc(), doc)}
        (ROOT / "data" / "books" / f"{b['slug']}.json").write_text(json.dumps(info, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        out = pdf.parent
        texts = [page_text(p) for p in doc]
        (out / "search.json").write_text(json.dumps(texts, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        cover = out / "cover.webp"
        if not cover.exists():  # designed covers are kept; the first page is only a fallback
            pix = doc[0].get_pixmap(dpi=110)
            from PIL import Image
            Image.frombytes("RGB", (pix.width, pix.height), pix.samples).save(cover, "WEBP", quality=82, method=6)
        print(f"  {b['slug']}: {len(doc)} pages, {len(doc.get_toc())} contents entries")


if __name__ == "__main__":
    main()
