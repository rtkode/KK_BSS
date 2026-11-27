"""Zip a built storefront template for upload (Partners > Storefronts > Templates).

Usage, from a template's folder after `vite build`:  python3 ../package.py dist
Writes ../<key>-<version>.zip from the built folder, which must hold storefront.json (copied
from public/ by the build) and the entry page. With --builtin it also copies the zip to
backend/app/storefront_builtin/<key>.zip, so the platform installs it on startup.
"""

import json
import shutil
import sys
import zipfile
from pathlib import Path

SKIP = {".DS_Store", "Thumbs.db"}


def main() -> None:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    src = Path(args[0] if args else "dist").resolve()
    manifest = json.loads((src / "storefront.json").read_text("utf-8"))
    out = Path.cwd().parent / f"{manifest['key']}-{manifest['version']}.zip"
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for f in sorted(src.rglob("*")):
            if f.is_file() and f.name not in SKIP:
                z.write(f, f.relative_to(src).as_posix())
    print(f"{out} ({out.stat().st_size // 1024} KB)")
    if "--builtin" in sys.argv:
        dest = Path(__file__).resolve().parent.parent / "backend/app/storefront_builtin"
        dest.mkdir(parents=True, exist_ok=True)
        shutil.copy(out, dest / f"{manifest['key']}.zip")
        print(f"copied to {dest / (manifest['key'] + '.zip')}")


if __name__ == "__main__":
    main()
