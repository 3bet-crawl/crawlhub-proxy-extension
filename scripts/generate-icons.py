"""Generate crisp supersampled CrawlHub Proxy Manager icons (16/32/48/128) and promo tile."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ICONS_DIR = ROOT / 'src' / 'icons'
STORE_DIR = ROOT / 'store' / 'assets'
ICONS_DIR.mkdir(parents=True, exist_ok=True)
STORE_DIR.mkdir(parents=True, exist_ok=True)

BLUE = (37, 99, 235, 255)      # #2563eb
WHITE = (255, 255, 255, 255)
BORDER = (226, 231, 238, 255)  # #e2e7ee
INK = (30, 41, 59, 255)        # #1e293b
MUTED = (94, 107, 124, 255)    # #5e6b7c
SURFACE = (245, 246, 250, 255) # #f5f6fa


def draw_crawlhub_mark(draw: ImageDraw.ImageDraw, ox: float, oy: float, scale: float):
    """Draw the exact CrawlHub SVG mark from viewBox 0 0 32 32."""
    def pt(x, y):
        return (ox + x * scale, oy + y * scale)

    # Center diamond: M16 7 L20 16 L16 25 L12 16 Z
    draw.polygon([pt(16, 7), pt(20, 16), pt(16, 25), pt(12, 16)], fill=BLUE)

    # Four angled legs with stroke-width 3.4
    w = max(1, int(round(3.4 * scale)))
    legs = [
        [pt(3, 4), pt(10, 11), pt(12, 11)],
        [pt(29, 4), pt(22, 11), pt(20, 11)],
        [pt(3, 28), pt(10, 21), pt(12, 21)],
        [pt(29, 28), pt(22, 21), pt(20, 21)],
    ]
    for poly in legs:
        draw.line(poly, fill=BLUE, width=w, joint='curve')


def render_icon(size: int) -> Image.Image:
    ss = 8 if size <= 32 else 4
    canvas_size = size * ss
    img = Image.new('RGBA', (canvas_size, canvas_size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    pad = int(round(canvas_size * 0.04))
    radius = int(round(canvas_size * 0.22))
    border_w = max(1, int(round(canvas_size * 0.03)))
    draw.rounded_rectangle(
        [pad, pad, canvas_size - pad - 1, canvas_size - pad - 1],
        radius=radius,
        fill=WHITE,
        outline=BORDER,
        width=border_w,
    )

    inner = canvas_size * 0.66
    offset = (canvas_size - inner) / 2.0
    draw_crawlhub_mark(draw, offset, offset, inner / 32.0)

    return img.resize((size, size), Image.Resampling.LANCZOS)


def render_promo_tile() -> Image.Image:
    w, h = 440, 280
    img = Image.new('RGBA', (w, h), WHITE)
    draw = ImageDraw.Draw(img)

    # Clean Folded-light subtle top accent bar and card background
    draw.rectangle([0, 0, w, 6], fill=BLUE)
    draw.rounded_rectangle([24, 24, w - 24, h - 24], radius=14, fill=SURFACE, outline=BORDER, width=2)

    # Brand mark badge
    draw.rounded_rectangle([46, 52, 114, 120], radius=14, fill=WHITE, outline=BORDER, width=2)
    draw_crawlhub_mark(draw, 58, 64, 44 / 32.0)

    def load_font(sz, bold=False):
        candidates = [
            '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf' if bold else '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
            '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf' if bold else '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
        ]
        for path in candidates:
            if Path(path).exists():
                return ImageFont.truetype(path, sz)
        return ImageFont.load_default()

    f_title = load_font(26, bold=True)
    f_sub = load_font(15, bold=False)
    f_pill = load_font(12, bold=True)

    draw.text((132, 58), 'CrawlHub', fill=INK, font=f_title)
    draw.text((132, 90), 'Proxy Manager', fill=BLUE, font=f_title)
    draw.text((46, 146), 'Free HTTP, HTTPS & SOCKS5 switcher', fill=INK, font=f_sub)
    draw.text((46, 170), 'Domain rules, WebRTC lock, CrawlHub sync', fill=MUTED, font=f_sub)

    # Feature pills
    pills = ['HTTP / SOCKS5', 'Auto-Switch', 'WebRTC Lock']
    px = 46
    for label in pills:
        tw = draw.textlength(label, font=f_pill)
        pw = int(tw) + 20
        draw.rounded_rectangle([px, 206, px + pw, 234], radius=7, fill=WHITE, outline=BORDER, width=1)
        draw.text((px + 10, 213), label, fill=BLUE, font=f_pill)
        px += pw + 10

    return img.convert('RGB')


def main():
    for sz in (16, 32, 48, 128):
        icon = render_icon(sz)
        icon.save(ICONS_DIR / f'icon-{sz}.png', format='PNG')
        if sz == 128:
            icon.save(STORE_DIR / 'icon-128.png', format='PNG')
    promo = render_promo_tile()
    promo.save(STORE_DIR / 'promo-440x280.png', format='PNG')
    print('Generated icons (16, 32, 48, 128) and promo-440x280.png')


if __name__ == '__main__':
    main()
