"""Draws the ET-MOTION icon: a dark rounded square with a blue play shape and motion lines.
Usage: python tools/make_icon.py  (writes web/img/icon.png and assets/et-motion.ico)"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
BLUE = (0, 153, 255)


def draw(size):
    s = size * 4
    im = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.22), fill=(16, 18, 22, 255))
    # soft blue glow
    glow = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    ImageDraw.Draw(glow).ellipse([s * 0.25, s * 0.2, s * 0.95, s * 0.8], fill=BLUE + (90,))
    im.alpha_composite(glow.filter(ImageFilter.GaussianBlur(s * 0.12)))
    d = ImageDraw.Draw(im)
    # motion lines
    for i, (y, x0) in enumerate([(0.36, 0.14), (0.5, 0.08), (0.64, 0.14)]):
        d.rounded_rectangle([s * x0, s * (y - 0.03), s * 0.36, s * (y + 0.03)], radius=int(s * 0.03), fill=BLUE + (255 - i * 0,))
    # play triangle
    d.polygon([(s * 0.42, s * 0.24), (s * 0.84, s * 0.5), (s * 0.42, s * 0.76)], fill=(255, 255, 255, 255))
    d.polygon([(s * 0.5, s * 0.38), (s * 0.7, s * 0.5), (s * 0.5, s * 0.62)], fill=BLUE + (255,))
    # clip to the rounded square
    mask = Image.new("L", (s, s), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.22), fill=255)
    im.putalpha(Image.composite(im.getchannel("A"), Image.new("L", (s, s), 0), mask))
    return im.resize((size, size), Image.LANCZOS)


def main():
    (ROOT / "web/img").mkdir(parents=True, exist_ok=True)
    (ROOT / "assets").mkdir(exist_ok=True)
    draw(256).save(ROOT / "web/img/icon.png")
    big = draw(256)
    big.save(ROOT / "assets/et-motion.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print("icon written")


if __name__ == "__main__":
    main()
