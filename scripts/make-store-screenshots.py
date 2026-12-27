"""Compose exact 1280x800 store screenshots from real Chromium extension renders."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
RAW = ROOT / 'store' / 'assets' / 'raw-shots'
OUT = ROOT / 'store' / 'assets'

BG = (245, 246, 250)
WHITE = (255, 255, 255)
BLUE = (37, 99, 235)
INK = (30, 41, 59)
MUTED = (94, 107, 124)
LINE = (226, 231, 238)


def font(sz, bold=False):
    paths = [
        '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf' if bold else '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
        '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf' if bold else '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
    ]
    for p in paths:
        if Path(p).exists():
            return ImageFont.truetype(p, sz)
    return ImageFont.load_default()


def paste_framed(canvas: Image.Image, shot_path: Path, box_x: int, box_y: int, max_w: int, max_h: int):
    img = Image.open(shot_path).convert('RGBA')
    scale = min(max_w / img.width, max_h / img.height)
    nw, nh = int(img.width * scale), int(img.height * scale)
    resized = img.resize((nw, nh), Image.Resampling.LANCZOS)

    draw = ImageDraw.Draw(canvas)
    # Subtle card shadow & frame
    draw.rounded_rectangle([box_x - 3, box_y - 3, box_x + nw + 3, box_y + nh + 3], radius=14, fill=(220, 226, 236))
    draw.rounded_rectangle([box_x - 1, box_y - 1, box_x + nw + 1, box_y + nh + 1], radius=12, fill=WHITE, outline=LINE, width=2)
    canvas.paste(resized, (box_x, box_y), resized)


def make_slide_1():
    c = Image.new('RGB', (1280, 800), BG)
    d = ImageDraw.Draw(c)
    d.rectangle([0, 0, 1280, 8], fill=BLUE)

    f_eyebrow = font(18, True)
    f_h1 = font(44, True)
    f_body = font(21, False)
    f_bullet = font(19, False)

    d.text((76, 110), 'CRAWLHUB PROXY MANAGER', fill=BLUE, font=f_eyebrow)
    d.text((76, 152), 'Switch HTTP, HTTPS,', fill=INK, font=f_h1)
    d.text((76, 206), 'and SOCKS5 proxies', fill=INK, font=f_h1)
    d.text((76, 260), 'in one click.', fill=BLUE, font=f_h1)

    d.text((76, 344), 'Works free with any proxy provider. No account needed.', fill=MUTED, font=f_body)

    bullets = [
        'Automatic HTTP 407 proxy authentication',
        'Quick paste any format (URL or host:port:user:pass)',
        'Live exit IP check and 1-click Copy cURL',
        'WebRTC non-proxied UDP leak protection',
        'Zero analytics and local-only credential storage',
    ]
    by = 415
    for b in bullets:
        d.ellipse([78, by + 7, 88, by + 17], fill=BLUE)
        d.text((102, by), b, fill=INK, font=f_bullet)
        by += 44

    paste_framed(c, RAW / 'popup-profiles.png', 760, 72, 440, 660)
    c.save(OUT / 'screenshot-1-profiles-1280x800.png', format='PNG')


def make_slide_2():
    c = Image.new('RGB', (1280, 800), BG)
    d = ImageDraw.Draw(c)
    d.rectangle([0, 0, 1280, 8], fill=BLUE)

    f_h1 = font(34, True)
    f_sub = font(19, False)
    d.text((70, 44), 'Auto-Switch domain rules and optional CrawlHub sync', fill=INK, font=f_h1)
    d.text((70, 92), 'Route selected domains through proxies with PAC rules, or sync CrawlHub Residential and Static ISP lists.', fill=MUTED, font=f_sub)

    paste_framed(c, RAW / 'popup-rules.png', 165, 148, 415, 615)
    paste_framed(c, RAW / 'popup-crawlhub.png', 695, 148, 415, 615)
    c.save(OUT / 'screenshot-2-rules-1280x800.png', format='PNG')


def make_slide_3():
    c = Image.new('RGB', (1280, 800), BG)
    d = ImageDraw.Draw(c)
    d.rectangle([0, 0, 1280, 8], fill=BLUE)

    f_h1 = font(34, True)
    f_sub = font(19, False)
    d.text((70, 36), 'Bulk import, bypass lists, and local-only backup', fill=INK, font=f_h1)
    d.text((70, 82), 'Import hundreds of proxies in one paste, control bypass domains, and keep passwords out of JSON exports by default.', fill=MUTED, font=f_sub)

    paste_framed(c, RAW / 'options.png', 120, 134, 1040, 628)
    c.save(OUT / 'screenshot-3-settings-1280x800.png', format='PNG')


if __name__ == '__main__':
    make_slide_1()
    make_slide_2()
    make_slide_3()
    print('Composed 3 store screenshots at 1280x800.')
