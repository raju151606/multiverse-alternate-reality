#!/usr/bin/env python3
"""TEXTURES builder (Godot): prepare the 15 Poly Haven CC0 sets for Godot from the md5-verified sources in
../southpark/assets-src/polyhaven/<set>/ (fetched by ../southpark/tools/fetch-textures.mjs).

Same processing as ../southpark/tools/pack-textures.mjs, so the shaders port 1:1:
  <set>/c.jpg    colour at the shipped size (2k asphalt_02 / brushed_concrete_03, else 1k), AO baked in,
                 sidewalk joints baked (brushed_concrete_03), planks rotated 90° (white_planks_clean)
  <set>/n.png    OpenGL normal (green up) at 512, rotation-corrected, joint V-groove
  <set>/orh.png  R = AO, G = roughness (+ joints), B = height (displacement or 128) at 512
Godot imports them with VRAM compression (BPTC/S3TC desktop, ETC2/ASTC web), mipmaps, n.png in normal-map mode
(see the .import files this script writes). manifest.json keeps tile sizes, mean colours and source md5s.
Usage: python3 assets/textures/prep_textures.py   (idempotent; rewrites outputs)
"""
import hashlib, json, math, os, sys
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.normpath(os.path.join(HERE, '../../../southpark/assets-src/polyhaven'))
JS_MANIFEST = os.path.normpath(os.path.join(HERE, '../../../southpark/public/assets/tex/manifest.json'))

# id: (colour size, rotate, joints, displacement, use)  -- mirrors ../southpark/tools/texture-sets.mjs
SETS = {
    'asphalt_02': (2048, False, False, False, 'asphaltWorn'),
    'clean_asphalt': (1024, False, False, False, 'asphalt, wetAsphalt'),
    'tarred_gravel': (1024, False, False, False, 'asphaltPatch, roofGravel, roofTar'),
    'brushed_concrete_03': (2048, False, True, True, 'sidewalk, curb, gutter, concrete (joints every 1.5 m)'),
    'cracked_concrete': (1024, False, False, False, 'lotPaving'),
    'red_brick_03': (1024, False, False, True, 'brickRed'),
    'brick_wall_10': (1024, False, False, True, 'brickOxblood'),
    'whitewashed_brick': (1024, False, False, True, 'brickPainted'),
    'white_planks_clean': (1024, True, False, True, 'woodSiding, trim (rotated to horizontal)'),
    'white_stucco': (1024, False, False, False, 'stucco'),
    'corrugated_iron_02': (1024, False, False, True, 'corrugated'),
    'painted_metal_shutter': (1024, False, False, False, 'rollupDoor, metalPaint'),
    'leafy_grass': (1024, False, False, False, 'lawn, lawnDry, hedge'),
    'bark_platanus': (1024, False, False, True, 'bark, barkFicus (London plane)'),
    'stadium_limestone_gravel_floor': (1024, False, False, False, 'path (decomposed granite)'),
}
NSIZE = RSIZE = 512
AO_BAKE = 0.55
JOINT = dict(halfW=0.006, margin=0.03, groove=0.012, heightHalfW=0.008)


def load(path, size, rot):
    im = Image.open(path).convert('RGB')
    if im.size != (size, size): im = im.resize((size, size), Image.LANCZOS)
    if rot: im = im.rotate(-90, expand=True)  # 90° clockwise, as sharp.rotate(90)
    return np.asarray(im).astype(np.float32)


def edge_dist(n):
    i = np.arange(n, dtype=np.float32)
    return np.minimum(i + 0.5, n - i - 0.5)


def joint_mask(n, tile, half_w):
    px = half_w / tile * n
    d = np.minimum(edge_dist(n)[None, :], edge_dist(n)[:, None])
    return np.clip(1 - d / px, 0, 1)


def md5(p):
    return hashlib.md5(open(p, 'rb').read()).hexdigest()


def import_file(res_path, normal=False, alpha_cov=False):
    # Godot texture import settings: VRAM compressed + mipmaps (+ normal-map mode). uid/dest are filled by Godot.
    return '\n'.join([
        '[remap]', '', 'importer="texture"', 'type="CompressedTexture2D"', '', '[deps]', '',
        f'source_file="{res_path}"', '', '[params]', '',
        'compress/mode=2', 'compress/high_quality=false', 'compress/lossy_quality=0.7',
        'compress/uastc_level=0', 'compress/rdo_quality_loss=0.0', 'compress/hdr_compression=1',
        f'compress/normal_map={1 if normal else 2}', 'compress/channel_pack=0',
        'mipmaps/generate=true', 'mipmaps/limit=-1',
        f'mipmaps/preserve_alpha_test_coverage={"true" if alpha_cov else "false"}', 'mipmaps/alpha_test_threshold=0.5', 'roughness/mode=0', 'roughness/src_normal=""',
        'process/channel_remap/red=0', 'process/channel_remap/green=1', 'process/channel_remap/blue=2',
        'process/channel_remap/alpha=3', 'process/fix_alpha_border=true', 'process/premult_alpha=false',
        'process/normal_map_invert_y=false', 'process/hdr_as_srgb=false', 'process/hdr_clamp_exposure=false',
        'process/size_limit=0', 'detect_3d/compress_to=0', ''])


def write_import(imp, body):
    if os.path.exists(imp):  # keep Godot's uid/dest lines, replace params
        old = open(imp).read()
        body = old.split('[params]')[0] + '[params]' + body.split('[params]')[1]
    open(imp, 'w').write(body)


def gen_imports():
    """import settings + md5s for the canvases baked by bake_canvases.mjs (gen/high, gen/low)"""
    out = {}
    for tier in ('high', 'low'):
        d = os.path.join(HERE, 'gen', tier)
        if not os.path.isdir(d): continue
        for f in sorted(os.listdir(d)):
            if not (f.endswith('.png') or f.endswith('.hdr')): continue
            stem = f.rsplit('.', 1)[0]
            write_import(os.path.join(d, f + '.import'),
                         import_file(f'res://assets/textures/gen/{tier}/{f}', normal=stem.endswith('_n'), alpha_cov=stem.startswith('card_')))
            out[f'{tier}/{f}'] = md5(os.path.join(d, f))
    return out


def main():
    js = json.load(open(JS_MANIFEST))['sets']
    manifest = {'version': 1, 'generated': 'assets/textures/prep_textures.py', 'source': '../southpark/assets-src/polyhaven', 'sets': {}}
    credits = ['# Texture credits (Godot build)', '',
               'All photo textures are from [Poly Haven](https://polyhaven.com), licensed **CC0**. Prepared by `assets/textures/prep_textures.py`',
               'from the md5-verified sources of the three.js build. Atlases, markings, cards and the sky are the procedural canvases of the web build, baked by `assets/textures/bake_canvases.mjs` (gen/high, gen/low).', '',
               '| Poly Haven id | Name | Authors | Used for | Source | Licence |', '|---|---|---|---|---|---|']
    for sid, (size, rot, joints, disp, use) in SETS.items():
        d = os.path.join(SRC, sid); out = os.path.join(HERE, sid)
        os.makedirs(out, exist_ok=True)
        files = json.load(open(os.path.join(d, 'files.json')))
        info = json.load(open(os.path.join(d, 'info.json')))
        tile = js[sid]['tile']
        src_md5 = {}
        for key, api in (('diff', 'Diffuse'), ('nor_gl', 'nor_gl'), ('arm', 'arm'), ('disp', 'Displacement')):
            if key == 'disp' and not disp: continue
            p = os.path.join(d, key + '.jpg')
            res = '2k' if size == 2048 and key == 'diff' else '1k'
            want = files[api].get(res, files[api].get('1k'))['jpg']['md5'] if api in files else None
            got = md5(p)
            # sources are fetched at one resolution per set; record what is on disk and whether it matches files.json
            match = any(v['jpg']['md5'] == got for v in files[api].values() if 'jpg' in v)
            if not match: sys.exit(f'{sid}/{key}.jpg: md5 {got} not in files.json')
            src_md5[key] = got
        # colour: AO baked, joints
        c = load(os.path.join(d, 'diff.jpg'), size, rot)
        arm_c = load(os.path.join(d, 'arm.jpg'), size, rot)
        k = 1 - AO_BAKE * (1 - arm_c[..., 0] / 255)
        if joints:
            j = joint_mask(size, tile, JOINT['halfW']); mg = joint_mask(size, tile, JOINT['margin'])
            k *= (1 - 0.6 * j) * (1 + 0.05 * ((mg > 0) & (j == 0)))
        c = np.clip(c * k[..., None], 0, 255)
        mean_packed = [round(float(v) / 255, 4) for v in c.reshape(-1, 3).mean(0)]
        Image.fromarray(c.astype(np.uint8)).save(os.path.join(out, 'c.jpg'), quality=92)
        # normal
        n = load(os.path.join(d, 'nor_gl.jpg'), NSIZE, rot) / 127.5 - 1
        nx, ny, nz = n[..., 0].copy(), n[..., 1].copy(), n[..., 2].copy()
        if rot: nx, ny = ny, -nx
        if joints:
            px = JOINT['groove'] / tile * NSIZE
            dx = edge_dist(NSIZE)[None, :].repeat(NSIZE, 0); dy = edge_dist(NSIZE)[:, None].repeat(NSIZE, 1)
            xs = np.arange(NSIZE)[None, :].repeat(NSIZE, 0); ys = np.arange(NSIZE)[:, None].repeat(NSIZE, 1)
            nx += np.where(dx < px, np.where(xs < NSIZE / 2, 1, -1) * 0.8 * (1 - dx / px), 0)
            ny += np.where(dy < px, np.where(ys < NSIZE / 2, -1, 1) * 0.8 * (1 - dy / px), 0)
        l = np.sqrt(nx * nx + ny * ny + nz * nz) + 1e-6
        nn = np.stack([nx / l, ny / l, nz / l], -1) * 0.5 + 0.5
        Image.fromarray((nn * 255).astype(np.uint8)).save(os.path.join(out, 'n.png'), optimize=True)
        # ORH
        a = load(os.path.join(d, 'arm.jpg'), RSIZE, rot)
        hv = load(os.path.join(d, 'disp.jpg'), RSIZE, rot)[..., 0] if disp else np.full((RSIZE, RSIZE), 128, np.float32)
        r = a[..., 1]
        if joints:
            j = joint_mask(RSIZE, tile, JOINT['heightHalfW']); hv = hv * (1 - 0.8 * j); r = np.minimum(255, r + 25 * j)
        orh = np.stack([a[..., 0], r, hv], -1)
        Image.fromarray(orh.astype(np.uint8)).save(os.path.join(out, 'orh.png'), optimize=True)
        for f, nm in (('c.jpg', False), ('n.png', True), ('orh.png', False)):
            imp = os.path.join(out, f + '.import')
            body = import_file(f'res://assets/textures/{sid}/{f}', nm)
            write_import(imp, body)
        manifest['sets'][sid] = {'name': info['name'], 'tile': tile, 'size': size, 'nsize': NSIZE, 'rsize': RSIZE, 'height': disp,
                                 'rot': rot, 'joints': joints, 'meanPacked': mean_packed, 'use': use, 'licence': 'CC0',
                                 'authors': list(info.get('authors', {}).keys()), 'url': f'https://polyhaven.com/a/{sid}', 'source_md5': src_md5}
        credits.append(f"| `{sid}` | {info['name']} | {', '.join(info.get('authors', {}).keys())} | {use} | https://polyhaven.com/a/{sid} | CC0 |")
        print(f'[prep] {sid:32s} c {size} n {NSIZE} orh {RSIZE}')
    manifest['generated_md5'] = gen_imports()  # procedural canvases (same drawing code as the web build)
    json.dump(manifest, open(os.path.join(HERE, 'manifest.json'), 'w'), indent=1)
    open(os.path.join(HERE, 'CREDITS.md'), 'w').write('\n'.join(credits) + '\n')


if __name__ == '__main__':
    main()
