"""앱 아이콘(icons/*.png)을 만듭니다: 남색 바탕에 펼친 책과 금색 십자가."""
from pathlib import Path

from PIL import Image, ImageDraw

NAVY = (36, 50, 74)
CREAM = (246, 243, 236)
GOLD = (196, 150, 70)
LINE = (190, 180, 160)
OUT = Path(__file__).resolve().parent.parent / "icons"


def draw(size: int, maskable: bool) -> Image.Image:
    s = 4
    n = size * s
    img = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if maskable:
        d.rectangle([0, 0, n, n], fill=NAVY)
        scale = 0.72
    else:
        d.rounded_rectangle([0, 0, n - 1, n - 1], radius=int(n * 0.22), fill=NAVY)
        scale = 0.86

    def p(x, y):
        c = n / 2
        return (c + (x - 0.5) * n * scale, c + (y - 0.5) * n * scale)

    # 십자가
    cx = 0.5
    w = 0.075
    d.rectangle([p(cx - w / 2, 0.10), p(cx + w / 2, 0.46)], fill=GOLD)
    d.rectangle([p(cx - 0.15, 0.19), p(cx + 0.15, 0.19 + w)], fill=GOLD)

    # 펼친 책
    left = [p(0.12, 0.56), p(0.48, 0.62), p(0.48, 0.90), p(0.12, 0.84)]
    right = [p(0.52, 0.62), p(0.88, 0.56), p(0.88, 0.84), p(0.52, 0.90)]
    d.polygon(left, fill=CREAM)
    d.polygon(right, fill=CREAM)
    lw = max(2, int(n * 0.008))
    for i in range(3):
        y = 0.66 + i * 0.06
        d.line([p(0.18, y), p(0.43, y + 0.045)], fill=LINE, width=lw)
        d.line([p(0.57, y + 0.045), p(0.82, y)], fill=LINE, width=lw)

    return img.resize((size, size), Image.LANCZOS)


def main():
    OUT.mkdir(exist_ok=True)
    draw(192, False).save(OUT / "icon-192.png")
    draw(512, False).save(OUT / "icon-512.png")
    draw(512, True).save(OUT / "maskable-512.png")
    print("icons ->", OUT)


if __name__ == "__main__":
    main()
