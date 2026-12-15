#!/usr/bin/env python3
"""Encrypt private documents for the password-protected page /vault/.

    pip install cryptography          # once
    python tools/encrypt_private.py   # asks for the password twice

Reads the files listed in private-originals/documents.json and writes
encrypted copies to vault/. Only the encrypted files are published; the
originals in private-originals/ must never be uploaded to the hosting
(the folder is listed in .gitignore).

Encryption: AES-256-GCM, key derived from the password with PBKDF2-SHA256
(600 000 iterations, random 16-byte salt). File names in vault/ are random,
and the list of documents itself is encrypted, so without the password a
visitor learns nothing except how many encrypted files there are.
Each run uses a new salt and new random names and replaces vault/ completely.
"""
from __future__ import annotations

import base64
import getpass
import json
import os
import secrets
import shutil
import sys
from pathlib import Path

try:
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
except ImportError:
    sys.exit("The 'cryptography' package is required:  pip install cryptography")

ROOT = Path(__file__).resolve().parent.parent
SRC = Path(os.environ.get("PRIVATE_SRC", ROOT / "private-originals"))
OUT = ROOT / "vault"
ITERATIONS = 600_000
MIN_LEN = 12


def b64(b: bytes) -> str:
    return base64.b64encode(b).decode("ascii")


def seal(aes: AESGCM, data: bytes) -> bytes:
    iv = secrets.token_bytes(12)
    return iv + aes.encrypt(iv, data, None)


def main() -> None:
    listing = SRC / "documents.json"
    if not listing.exists():
        sys.exit(f"Not found: {listing}")
    docs = json.loads(listing.read_text(encoding="utf-8"))["documents"]
    missing = [d["file"] for d in docs if not (SRC / d["file"]).exists()]
    if missing:
        sys.exit("Missing files in " + str(SRC) + ": " + ", ".join(missing))

    pw = getpass.getpass(f"Password for the private section (at least {MIN_LEN} characters): ")
    if len(pw) < MIN_LEN:
        sys.exit(f"Too short. Use at least {MIN_LEN} characters, for example four unrelated words.")
    if getpass.getpass("Repeat the password: ") != pw:
        sys.exit("The passwords do not match. Nothing was changed.")

    salt = secrets.token_bytes(16)
    key = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=ITERATIONS).derive(pw.encode("utf-8"))
    aes = AESGCM(key)

    tmp = ROOT / "vault.tmp"
    if tmp.exists():
        shutil.rmtree(tmp)
    tmp.mkdir()
    manifest = []
    for d in docs:
        raw = (SRC / d["file"]).read_bytes()
        blob = secrets.token_hex(12) + ".bin"
        (tmp / blob).write_bytes(seal(aes, raw))
        manifest.append({
            "blob": blob,
            "name": d.get("downloadName") or Path(d["file"]).name,
            "type": d.get("type") or "application/pdf",
            "size": len(raw),
            "title": d.get("title"),
            "note": d.get("note"),
            "group": d.get("group"),
        })
        print(f"  encrypted  {d['file']}  ({len(raw) // 1024} KB)")
    mname = secrets.token_hex(12) + ".bin"
    (tmp / mname).write_bytes(seal(aes, json.dumps({"documents": manifest}, ensure_ascii=False).encode("utf-8")))
    (tmp / "vault.json").write_text(json.dumps({
        "version": 1, "cipher": "AES-256-GCM", "kdf": "PBKDF2-SHA256",
        "iterations": ITERATIONS, "salt": b64(salt), "manifest": mname,
    }, indent=2) + "\n", encoding="utf-8")

    # keep the generated page (vault/index.html) and replace only the encrypted data
    page = OUT / "index.html"
    page_html = page.read_text(encoding="utf-8") if page.exists() else None
    if OUT.exists():
        shutil.rmtree(OUT)
    tmp.rename(OUT)
    if page_html is not None:
        page.write_text(page_html, encoding="utf-8")
    print(f"Done: {len(manifest)} documents in {OUT.relative_to(ROOT)}/. Run  python tools/build.py  if the page is missing.")


if __name__ == "__main__":
    main()
