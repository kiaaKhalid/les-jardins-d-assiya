import bpy, numpy as np, os
D = os.path.dirname(os.path.abspath(__file__)) if '__file__' in dir() else '/private/tmp/claude-501/s/240073775466/scratchpad/logo'
D = '/private/tmp/claude-501/s/240073775466/scratchpad/logo'
im = bpy.data.images.load(D + '/source.png')
w, h = im.size
px = np.array(im.pixels[:], dtype=np.float32).reshape(h, w, 4)[::-1]   # haut en premier
rgb = px[..., :3]
c = np.concatenate([rgb[:40, :40].reshape(-1, 3), rgb[:40, -40:].reshape(-1, 3), rgb[-40:, :40].reshape(-1, 3), rgb[-40:, -40:].reshape(-1, 3)])
bg = np.median(c, axis=0)
print("fond", bg)
diff = np.abs(rgb - bg).max(axis=2)
alpha = np.clip((diff - 0.035) / 0.26, 0, 1)
a3 = np.maximum(alpha[..., None], 1e-3)
col = np.clip(bg + (rgb - bg) / a3, 0, 1)
col[alpha < 0.004] = 0.0
alpha = np.round(alpha * 255) / 255
def save(name, rgbA, box=None, size=None):
    arr = rgbA
    if box:
        y0, y1, x0, x1 = box; arr = arr[y0:y1, x0:x1]
    H, W = arr.shape[:2]
    out = bpy.data.images.new(name, W, H, alpha=True)
    out.pixels[:] = arr[::-1].ravel()
    if size: out.scale(*size)
    out.filepath_raw = D + '/' + name; out.file_format = 'PNG'; out.save()
    print(name, out.size[:])
def bbox(a, y0=0, y1=None, x0=0, x1=None, m=12):
    sub = a[y0:y1, x0:x1] > 0.04
    ys, xs = np.where(sub)
    return (max(0, y0 + ys.min() - m), y0 + ys.max() + m + 1, max(0, x0 + xs.min() - m), x0 + xs.max() + m + 1)
full = np.dstack([col, alpha])
creme = np.array([0.969, 0.949, 0.910], dtype=np.float32)
clair = np.dstack([np.broadcast_to(creme, col.shape), alpha])
B = bbox(alpha)
print("bbox", B)
save('logo.png', full, B)
save('logo-clair.png', clair, B)
# symbole : l'arche et la palme, sans les longs traits lateraux ni le texte
S = bbox(alpha, 60, 492, 530, 1010, m=6)
print("symbole", S)
save('symbole-clair.png', clair, S)
save('symbole.png', full, S)
# favicon : symbole en couleur sur carre creme
y0, y1, x0, x1 = S
sym = full[y0:y1, x0:x1]
Hs, Ws = sym.shape[:2]; side = int(max(Hs, Ws) * 1.18)
sq = np.zeros((side, side, 4), np.float32); sq[..., :3] = bg; sq[..., 3] = 1
oy, ox = (side - Hs) // 2, (side - Ws) // 2
a = sym[..., 3:4]
sq[oy:oy+Hs, ox:ox+Ws, :3] = sym[..., :3] * a + sq[oy:oy+Hs, ox:ox+Ws, :3] * (1 - a)
save('apple-touch-icon.png', sq, size=(180, 180))
save('favicon.png', sq, size=(64, 64))
