#!/usr/bin/env python3
"""Rewrite the file list in plugin.deck.plg from what is in src/.

Run by .github/workflows/release.yml on every push to main (you never need to run it).
For every file under src/usr/local/emhttp/plugins/plugin.deck/ it writes one line

    <FILE Name="&cache;/assets/deck.js"><URL>&src;/assets/deck.js</URL><MD5>...</MD5><SHA256>...</SHA256></FILE>

between the FILES:BEGIN / FILES:END markers. Community Applications requires an MD5 on
every downloaded file; the SHA256 is the stronger check, and Unraid's plugin manager
verifies both. On the GitHub runner the checkout has LF line endings (see
.gitattributes), so these are exactly the bytes raw.githubusercontent.com serves.

It also refuses to release when:
  - the version in <!ENTITY version "..."> has no "###<version>" entry in <CHANGES>
  - the .plg is not well-formed XML
Exit code 0 = ok (file may or may not have changed), 1 = refused.
"""
import hashlib
import pathlib
import re
import sys
import xml.dom.minidom

ROOT = pathlib.Path(__file__).resolve().parents[2]
PLG = ROOT / "plugin.deck.plg"
SRC = ROOT / "src/usr/local/emhttp/plugins/plugin.deck"
BEGIN = "<!-- FILES:BEGIN - written automatically by .github/workflows/release.yml on every push; do not edit by hand -->"
END = "<!-- FILES:END -->"


def fail(msg):
    print(f"ERROR: {msg}", file=sys.stderr)
    sys.exit(1)


text = PLG.read_text(encoding="utf-8").replace("\r\n", "\n")
m = re.search(r'<!ENTITY\s+version\s+"([^"]+)"', text)
if not m:
    fail("cannot find <!ENTITY version \"...\"> in plugin.deck.plg")
version = m.group(1)
if not re.search(r"^###\s*" + re.escape(version) + r"\s*$", text, re.M):
    fail(f"version {version} has no release notes: add a line '###{version}' and its notes to <CHANGES>")
# The newest release notes must be for this version. Catches "added notes, forgot to change the version",
# which would otherwise re-release changed files under the old version number (existing installs never update).
changes = re.search(r"<CHANGES>(.*?)</CHANGES>", text, re.S)
first = re.search(r"^###\s*(\S+)", changes.group(1) if changes else "", re.M)
if first and first.group(1) != version:
    fail(f"the newest entry in <CHANGES> is ###{first.group(1)}, but the version is {version}: "
         f"change <!ENTITY version \"...\"> to {first.group(1)} (or put the ###{version} entry first)")
if BEGIN not in text or END not in text:
    fail("the FILES:BEGIN / FILES:END markers are missing from plugin.deck.plg")

# The icon lives in branding/: logo2.png there is the one file to edit. It is copied into the
# plugin here, so the installed plugin, the Plugins page and CA always show the same picture.
BRAND_ICON = ROOT / "branding/logo2.png"
PLUGIN_ICON = SRC / "images/plugin.deck.png"
if BRAND_ICON.is_file() and (not PLUGIN_ICON.is_file() or BRAND_ICON.read_bytes() != PLUGIN_ICON.read_bytes()):
    PLUGIN_ICON.parent.mkdir(parents=True, exist_ok=True)
    PLUGIN_ICON.write_bytes(BRAND_ICON.read_bytes())
    print("  icon: copied branding/logo2.png -> images/plugin.deck.png")

lines = []
for f in sorted(p for p in SRC.rglob("*") if p.is_file()):
    rel = f.relative_to(SRC).as_posix()
    if re.search(r'[&<>"\s]', rel):
        fail(f"file name not allowed in a .plg (spaces or XML characters): {rel}")
    data = f.read_bytes()
    md5 = hashlib.md5(data).hexdigest()
    sha256 = hashlib.sha256(data).hexdigest()
    lines.append(f'<FILE Name="&cache;/{rel}"><URL>&src;/{rel}</URL><MD5>{md5}</MD5><SHA256>{sha256}</SHA256></FILE>')
    print(f"  {md5}  {rel}")
if not lines:
    fail(f"no files found under {SRC}")

head, rest = text.split(BEGIN, 1)
_, tail = rest.split(END, 1)
new = head + BEGIN + "\n" + "\n".join(lines) + "\n" + END + tail

# Well-formed check with the entities expanded away (minidom does not need them resolved to parse).
try:
    xml.dom.minidom.parseString(new.encode("utf-8"))
except Exception as e:  # noqa: BLE001
    fail(f"plugin.deck.plg is not valid XML after the update: {e}")

if new != text:
    PLG.write_text(new, encoding="utf-8", newline="\n")
    print(f"plugin.deck.plg updated for {version} ({len(lines)} files)")
else:
    print(f"plugin.deck.plg already current for {version} ({len(lines)} files)")
print(f"VERSION={version}")
