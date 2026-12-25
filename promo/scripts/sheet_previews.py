# 把 preview_times.mjs 输出的 PNG 静帧拼成联系表，便于整体审视
import glob, os, sys
from PIL import Image, ImageDraw, ImageFont

root = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), '.work', 'previews')
tag = sys.argv[1] if len(sys.argv) > 1 else 'cur'
out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(root, f'sheet_{tag}.jpg')
files = sorted(glob.glob(os.path.join(root, f'{tag}_t_*.png')))
if not files:
    raise SystemExit('no files')
cols = 4
tw, th = 480, 270
rows = (len(files) + cols - 1) // cols
pad = 14
label_h = 22
W = cols * tw + (cols + 1) * pad
H = rows * (th + label_h) + (rows + 1) * pad
sheet = Image.new('RGB', (W, H), (32, 30, 28))
d = ImageDraw.Draw(sheet)
try:
    font = ImageFont.truetype(r'C:\Windows\Fonts\segoeui.ttf', 15)
except Exception:
    font = ImageFont.load_default()
for i, f in enumerate(files):
    im = Image.open(f).convert('RGB')
    if im.size != (1920, 1080):
        im = im.resize((1920, 1080))
    im = im.resize((tw, th), Image.LANCZOS)
    x = pad + (i % cols) * (tw + pad)
    y = pad + (i // cols) * (th + label_h + pad)
    sheet.paste(im, (x, y))
    label = os.path.basename(f).replace(f'{tag}_t_', '').replace('.png', '') + 's'
    d.text((x + 2, y + th + 2), label, fill=(235, 228, 214), font=font)
sheet.save(out, quality=90)
print(out, sheet.size, len(files), 'frames')