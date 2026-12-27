"""Upright pictures for the first screen, cut from media/<slug>.webp around the face (focus in content/markets.ts). Needs Pillow."""
import re
from pathlib import Path
from PIL import Image

root = Path(__file__).resolve().parent.parent
for slug, focus in re.findall(r"slug: '(\w+)'.*?focus: (\d+)", (root / 'content/markets.ts').read_text(), re.S):
    im = Image.open(root / f'public/media/{slug}.webp').convert('RGB')
    width = round(im.height * 0.822)
    left = round((im.width - width) * int(focus) / 100)
    im.crop((left, 0, left + width, im.height)).save(root / f'public/media/{slug}-p.webp', quality=74, method=6)
