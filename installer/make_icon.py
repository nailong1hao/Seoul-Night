# 生成程序图标 installer/icon.ico（深蓝六角 + 浅色交叉线，与网页 favicon 一致）
# 用法: python -I installer/make_icon.py
import math
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).with_name('icon.ico')
S = 256
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
cx = cy = S / 2
R = S * 0.47
hexagon = [(cx + R * math.cos(math.radians(90 + 60 * i)), cy + R * math.sin(math.radians(90 + 60 * i))) for i in range(6)]
d.polygon(hexagon, fill=(38, 60, 80, 255), outline=(231, 229, 220, 255), width=10)
inner = [(cx + R * .78 * math.cos(math.radians(90 + 60 * i)), cy + R * .78 * math.sin(math.radians(90 + 60 * i))) for i in range(6)]
for a, b in [(0, 3), (1, 4), (2, 5)]:
    d.line([inner[a], inner[b]], fill=(231, 229, 220, 255), width=9)
d.ellipse((cx - 22, cy - 22, cx + 22, cy + 22), fill=(194, 91, 82, 255), outline=(231, 229, 220, 255), width=6)
img.save(OUT, sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print('icon ->', OUT)
