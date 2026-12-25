"""Copy what the Next.js storefront takes from the templates, before each build:

- storefront-templates/_kit/*.tsx -> lib/kit/ (the shared shop kit: customer form, offers, tokens,
  eSIM choice, customer accounts), with their CSS imports taken out (pages-router components
  can't import CSS; each theme links its own stylesheet instead).
- storefront-templates/_kit/account.css, mvno.css -> public/theme/kit/: for the default pages.
- the built Emosim template (backend/app/storefront_builtin/emosim.zip) -> public/theme/emosim/:
  its stylesheet (kit styles included), fonts, pictures and flags, so the Next.js Emosim pages
  look exactly like the template and stay in step with the version KK BSS ships.

Run from storefront-next (npm runs it as predev / prebuild). The copies are git-ignored.
"""

import re
import shutil
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
ROOT = HERE.parent

kit = HERE / "lib" / "kit"
shutil.rmtree(kit, ignore_errors=True)
kit.mkdir(parents=True)
for f in (ROOT / "storefront-templates" / "_kit").glob("*.tsx"):
    text = re.sub(r'^import "[^"]+\.css";\n', "", f.read_text("utf-8"), flags=re.M)
    (kit / f.name).write_text(text, "utf-8")

styles = HERE / "public" / "theme" / "kit"
shutil.rmtree(styles, ignore_errors=True)
styles.mkdir(parents=True)
for name in ("account.css", "mvno.css"):
    shutil.copy(ROOT / "storefront-templates" / "_kit" / name, styles / name)

out = HERE / "public" / "theme" / "emosim"
shutil.rmtree(out, ignore_errors=True)
with zipfile.ZipFile(ROOT / "backend" / "app" / "storefront_builtin" / "emosim.zip") as z:
    for name in z.namelist():
        if name.endswith("/") or name.endswith((".html", ".js", ".json", ".map")):
            continue
        dest = out / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(z.read(name))
css = sorted((out / "build").glob("index-*.css"))
if not css:
    raise SystemExit("emosim.zip has no stylesheet")
css[0].rename(out / "build" / "emosim.css")
print(f"kit: {len(list(kit.iterdir()))} files; emosim theme: {sum(1 for _ in out.rglob('*'))} files")
