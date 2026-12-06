import math
from PIL import Image, ImageDraw
S = 1000  # draw big, downsample to 100x100
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# House: one silhouette (roof with eaves + body) so there are no overlapping edges
HOUSE, EDGE, W = (200, 200, 200, 255), (90, 90, 90, 255), 26
chim = [(665, 150), (745, 150), (745, 330), (665, 330)]
d.polygon(chim, fill=HOUSE)
d.line(chim[3:] + chim[:4], fill=EDGE, width=W, joint="curve")
house = [(500, 60), (960, 470), (850, 470), (850, 950), (150, 950), (150, 470), (40, 470)]
d.polygon(house, fill=HOUSE)
d.line(house + house[:2], fill=EDGE, width=W, joint="curve")

# Fan: four swept blades, front view, centered on the house body
cx, cy, R = 500, 580, 290
d.ellipse([cx - R, cy - R, cx + R, cy + R], fill=(245, 245, 245, 255), outline=(70, 70, 70, 255), width=18)  # guard
BLADE = (60, 60, 60, 255)
for k in range(4):
    base = math.radians(45 + 90 * k)
    pts = []
    n = 40
    for i in range(n + 1):  # leading edge out
        t = i / n
        r = 40 + t * 225
        a = base + 0.55 * math.sin(math.pi * t) + 0.25 * t
        pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    for i in range(n, -1, -1):  # trailing edge back
        t = i / n
        r = 40 + t * 225
        a = base - 0.15 * math.sin(math.pi * t) + 0.25 * t
        pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    d.polygon(pts, fill=BLADE)
d.ellipse([cx - 60, cy - 60, cx + 60, cy + 60], fill=(120, 120, 120, 255), outline=(40, 40, 40, 255), width=14)  # hub

img.resize((100, 100), Image.LANCZOS).save("icon.png")  # run from branding/
