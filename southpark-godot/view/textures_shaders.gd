## TEXTURES builder: Godot shading-language sources for view/textures.gd (the TSL node effects of the JS build).
## Kept to features both renderers have (Forward+ and Compatibility/web): no BACKLIGHT, no ALPHA_HASH, no SSS;
## normal maps use a derivative (cotangent) frame, so meshes need no tangents; UVs follow the three.js
## convention (V up, metres) and images are sampled at (u, -v) / (u, 1 - v) so builders port UV numbers 1:1.
extends RefCounted

const COMMON := """
global uniform float sp_wetness;
global uniform vec3 sp_sun_dir;
global uniform vec3 sp_sun_color;
global uniform float sp_translucency;
#define LUMA vec3(0.2126, 0.7152, 0.0722)
// The Compatibility renderer (web) hands shaders sRGB-encoded texels and source_color uniforms and takes ALBEDO /
// EMISSION as sRGB. Every library shader works in linear (as on Forward+): decode in with sp_lin, encode out with
// sp_out; COLOR (vertex / instance colour) is treated as linear on both renderers, like the JS build.
#if CURRENT_RENDERER == RENDERER_COMPATIBILITY
vec3 sp_lin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 sp_out(vec3 c) { c = max(c, vec3(0.0)); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
#else
vec3 sp_lin(vec3 c) { return c; }
vec3 sp_out(vec3 c) { return c; }
#endif
vec3 sp_g(vec3 p) { // hashed gradient (unit-ish) for 3D Perlin noise
	p = fract(p * vec3(0.1031, 0.1030, 0.0973));
	p += dot(p, p.yxz + 33.33);
	return normalize(fract((p.xxy + p.yxx) * p.zyx) * 2.0 - 1.0);
}
// 3D gradient (Perlin) noise in [-1, 1]: the same distribution as MaterialX/TSL mx_noise_float, which the JS build used
float sp_noise(vec3 x) {
	vec3 i = floor(x); vec3 f = fract(x);
	vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
	float n000 = dot(sp_g(i), f), n100 = dot(sp_g(i + vec3(1, 0, 0)), f - vec3(1, 0, 0));
	float n010 = dot(sp_g(i + vec3(0, 1, 0)), f - vec3(0, 1, 0)), n110 = dot(sp_g(i + vec3(1, 1, 0)), f - vec3(1, 1, 0));
	float n001 = dot(sp_g(i + vec3(0, 0, 1)), f - vec3(0, 0, 1)), n101 = dot(sp_g(i + vec3(1, 0, 1)), f - vec3(1, 0, 1));
	float n011 = dot(sp_g(i + vec3(0, 1, 1)), f - vec3(0, 1, 1)), n111 = dot(sp_g(i + vec3(1, 1, 1)), f - vec3(1, 1, 1));
	return mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y), mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z) * 0.982 * 1.15;
}
// tangent frame from screen derivatives (view space). uv = logical UV (V up). Columns: T (+u), B (+v), N.
mat3 sp_tbn(vec3 N, vec3 p, vec2 uv) {
	vec3 dp1 = dFdx(p); vec3 dp2 = dFdy(p); vec2 duv1 = dFdx(uv); vec2 duv2 = dFdy(uv);
	vec3 dp2perp = cross(dp2, N); vec3 dp1perp = cross(N, dp1);
	vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
	vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
	float invmax = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-20));
	return mat3(T * invmax, B * invmax, N);
}
// OpenGL normal map texel (RG; z rebuilt, so RGTC/BC5 and ETC2-RG imports work) → view-space normal
vec3 sp_nmap(mat3 tbn, vec2 rg, float scale) {
	vec2 xy = (rg * 2.0 - 1.0) * scale;
	float z = sqrt(max(1.0 - dot(xy, xy), 0.0));
	return normalize(tbn * vec3(xy, max(z, 0.05)));
}
float sp_macro(vec3 wp, vec3 m) { return sp_noise(wp * vec3(m.y, m.y * m.z, m.y)) * m.x + 1.0; }
float sp_streaks(vec3 wp, float sc) {
	return smoothstep(0.15, 0.85, (sp_noise(wp * vec3(sc, sc * 0.08, sc)) * 0.5 + 0.5) * (sp_noise(wp * 0.05) * 0.5 + 0.6));
}
"""

## Ground / wall PBR (the JS `pbr()`): recipe features are uniform switches (f_*), so every recipe shares one compiled
## shader per tier (#defines only for NORMALMAP and TRIPLANAR). Fewer pipelines = less driver memory.
const PBR := """
shader_type spatial;
render_mode depth_draw_opaque, cull_back;
%DEFINES%
%COMMON%
uniform sampler2D albedo_tex : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D orh_tex : hint_default_white, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D normal_tex : hint_normal, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D detail_tex : source_color, filter_linear_mipmap, repeat_enable;
// feature switches: uniform branches (one compiled shader for every ground/wall recipe; coherent, cheap on GPUs)
uniform bool f_slabs = false;
uniform bool f_parallax = false;
uniform bool f_bomb = false;
uniform bool f_contrast = false;
uniform bool f_sat = false;
uniform bool f_worn = false;
uniform bool f_grain = false;
uniform bool f_soot = false;
uniform bool f_detail = false;
uniform bool f_wet = false;
uniform bool f_lowspots = false;
uniform bool f_tracks = false;
uniform bool heavy = false;
uniform vec3 tint = vec3(1.0);
uniform float inv_tile = 1.0;
uniform float tile_m = 1.0;
uniform float lum_mean = 0.2;
uniform float contrast = 1.0;
uniform float sat = 1.0;
uniform vec3 macro_p = vec3(0.0, 0.1, 1.0);
uniform float grain = 0.0;
uniform float soot = 0.0;
uniform float normal_scale = 1.0;
uniform float rough_mul = 1.0;
uniform float rough_add = 0.0;
uniform float metal = 0.0;
uniform float parallax = 0.0;
uniform float slabs_amt = 0.0;
uniform float detail_scale = 4.7;
uniform vec3 worn_tint = vec3(1.0);
uniform vec3 dirt_tint = vec3(1.0);
uniform int track_axis = 0;
uniform float track_at = 0.0;
uniform float track_lanes[16];
uniform int track_count = 0;
uniform float track_half = 0.8;
uniform float track_width = 0.5;
uniform float emissive_intensity = 0.0;
varying vec3 v_world;
#ifdef TRIPLANAR
varying vec3 v_wn;
#endif
void vertex() {
	v_world = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
#ifdef TRIPLANAR
	v_wn = normalize((MODEL_MATRIX * vec4(NORMAL, 0.0)).xyz);
#endif
}
vec4 samp(sampler2D t, vec2 suv, vec2 gx, vec2 gy, float bm, vec2 suvB, vec2 gxB, vec2 gyB) {
	vec4 a = textureGrad(t, suv, gx, gy);
	if (f_bomb) {
	a = mix(a, textureGrad(t, suvB, gxB, gyB), bm);
	}
	return a;
}
void fragment() {
	vec3 wp = v_world;
#ifdef TRIPLANAR
	vec3 bw = pow(abs(v_wn), vec3(4.0)); bw /= (bw.x + bw.y + bw.z);
	vec2 pyz = vec2(wp.z, -wp.y) * inv_tile, pxz = wp.xz * inv_tile, pxy = vec2(wp.x, -wp.y) * inv_tile;   // walls V up
	vec4 orh = texture(orh_tex, pyz) * bw.x + texture(orh_tex, pxz) * bw.y + texture(orh_tex, pxy) * bw.z;
	vec3 tx = sp_lin((texture(albedo_tex, pyz) * bw.x + texture(albedo_tex, pxz) * bw.y + texture(albedo_tex, pxy) * bw.z).rgb);
	vec2 luv = UV * inv_tile; vec2 luv0 = luv;
	float bm = 0.0;
#else
	vec2 luv = UV * inv_tile;
	vec2 luv0 = luv;
	vec2 cuv = luv;      // continuous coordinates for derivatives
	float slab_new = 0.0; float slab_k = 1.0;
	if (f_slabs) {
	// every tile is one slab: rotate / mirror it per slab (8 variants; joints stay on the edges) and vary its tone
	vec2 cell = floor(luv);
	float hA = fract(sin(dot(cell, vec2(12.9898, 78.233))) * 43758.5453);
	float hB = fract(sin(dot(cell, vec2(39.3468, 11.135))) * 24634.6345);
	float rot = floor(hA * 4.0);
	vec2 ru = luv;
	if (rot >= 3.0) ru = vec2(-luv.y, luv.x); else if (rot >= 2.0) ru = -luv; else if (rot >= 1.0) ru = vec2(luv.y, -luv.x);
	if (hB > 0.5) ru.x = -ru.x;
	luv = ru;
	slab_new = step(0.93, hB);
	slab_k = ((hA - 0.5) * slabs_amt + 1.0) * mix(1.0, 1.13, slab_new);
	}
	mat3 tbn = sp_tbn(normalize(NORMAL), VERTEX, UV);
	if (f_parallax) {
	{
		vec3 V = normalize(-VERTEX);
		vec3 vt = vec3(dot(V, normalize(tbn[0])), dot(V, normalize(tbn[1])), dot(V, NORMAL));
		float h0 = texture(orh_tex, vec2(luv.x, -luv.y)).b;
		luv += vt.xy / max(vt.z, 0.3) * (h0 - 0.5) * parallax * inv_tile;
	}
	}
	vec2 suv = vec2(luv.x, -luv.y);
	vec2 gx = dFdx(vec2(cuv.x, -cuv.y)), gy = dFdy(vec2(cuv.x, -cuv.y));
	float bm = 0.0; vec2 suvB = suv; vec2 gxB = gx; vec2 gyB = gy;
	if (f_bomb) {
	// texture bombing: a second rotated + offset sample blended by world noise hides the photo's period
	bm = smoothstep(-0.25, 0.25, sp_noise(wp * vec3(0.21, 0.0, 0.21)));
	vec2 lb = vec2(-luv.y, luv.x) + vec2(0.37, 0.61);
	suvB = vec2(lb.x, -lb.y); gxB = vec2(gx.y, gx.x); gyB = vec2(gy.y, gy.x);
	}
	vec4 orh = samp(orh_tex, suv, gx, gy, bm, suvB, gxB, gyB);
	vec3 tx = sp_lin(samp(albedo_tex, suv, gx, gy, bm, suvB, gxB, gyB).rgb);
#endif
	if (f_contrast) {
	tx *= pow(max(dot(tx, LUMA), 1e-4) / lum_mean, contrast - 1.0);  // luminance-ratio stretch: no clipping, no hue shift
	}
	if (f_sat) {
	tx = mix(vec3(dot(tx, LUMA)), tx, sat);
	}
	vec3 col = tx * tint;
	if (f_worn) {
	{
		float n = sp_noise(wp * vec3(0.09, 0.0, 0.09)) + sp_noise(wp * 0.45) * 0.3;
		col = mix(col, tx * worn_tint, smoothstep(0.25, 0.6, n) * 0.8);
		col = mix(col, tx * dirt_tint, smoothstep(0.55, 0.85, n) * 0.55);
	}
	}
#ifndef TRIPLANAR
	col *= slab_k * mix(vec3(1.0), vec3(0.97, 0.99, 1.03), slab_new);
#endif
	col *= sp_macro(wp, macro_p);
	if (f_grain) {
	col *= (sp_noise(wp * 48.0) * 0.65 + sp_noise(wp * 115.0) * 0.35) * grain + 1.0;
	}
	if (f_soot) {
	col *= 1.0 - sp_streaks(wp, 0.7) * soot;
	}
	float rough = orh.g * rough_mul + rough_add;
	float nscale = normal_scale;
#ifndef TRIPLANAR
	rough *= mix(1.0, 0.9, slab_new);
#endif
	if (f_detail) {
	{
		vec2 c0 = floor(luv0);
		vec2 off = vec2(fract(sin(dot(c0, vec2(7.13, 3.71))) * 9631.7), fract(sin(dot(c0, vec2(2.31, 8.97))) * 5413.3));
		vec4 d = texture(detail_tex, wp.xz / detail_scale + off);
		col = mix(col, sp_lin(d.rgb), d.a);
		rough = mix(rough, 0.6, d.a * 0.5);
		vec2 f = fract(luv0);
		float e = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y)) * tile_m;   // metres to the nearest joint
		float je = smoothstep(0.003, 0.018, e);
		col *= mix(vec3(0.6), vec3(1.0), je);
		rough = mix(1.0, rough, je); nscale = mix(0.3, nscale, je);
	}
	}
	if (f_wet) {
	{
		float w = clamp(sp_wetness * (sp_noise(wp * 0.09) * 0.3 + 0.85), 0.0, 1.0);
		col *= mix(1.0, 0.88, w); rough *= mix(1.0, 0.72, w);
	if (f_lowspots) {
		float wv = clamp(sp_wetness, 0.0, 1.0);
		float t0 = (heavy ? 0.42 : 0.6) - wv * 0.25; float k = min(wv * (heavy ? 1.0 : 0.85) + (heavy ? 0.15 : 0.1), 1.0);
		float ls = smoothstep(t0, t0 + 0.22, sp_noise(wp * vec3(0.11, 0.0, 0.11)) + sp_noise(wp * 0.6) * 0.18) * k * smoothstep(0.0, 0.15, wv);
		col *= mix(1.0, 0.6, ls); rough = mix(rough, 0.06, ls); nscale = mix(nscale, 0.12, ls);
	}
	}
	}
	if (f_tracks) {
	{
		float d = (track_axis == 0 ? wp.z : wp.x) - track_at;
		float jit = sp_noise(wp * vec3(0.15, 0.0, 0.15)) * 0.12;
		float mask = 0.0; float oil = 0.0;
		for (int i = 0; i < 16; i++) {
			if (i >= track_count) break;
			float c = track_lanes[i];
			mask = max(mask, 1.0 - smoothstep(track_width * 0.25, track_width * 0.75, abs(d - (c - track_half) + jit)));
			mask = max(mask, 1.0 - smoothstep(track_width * 0.25, track_width * 0.75, abs(d - (c + track_half) + jit)));
			oil = max(oil, 1.0 - smoothstep(0.1, 0.45, abs(d - c + jit)));
		}
		mask *= smoothstep(-0.4, 0.5, sp_noise(wp * vec3(0.35, 0.0, 0.35))) * 0.5 + 0.5;
		oil *= smoothstep(0.1, 0.8, sp_noise(wp * 1.3) * 0.5 + 0.5) * 0.8;
		col *= mix(1.0, 0.93, mask) * mix(1.0, 0.8, oil);   // tyre polish: slightly darker, a little glossier
		rough *= mix(1.0, 0.8, mask); nscale *= mix(1.0, 0.8, mask);
	}
	}
	ALBEDO = sp_out(col * COLOR.rgb);
	ROUGHNESS = clamp(rough, 0.03, 1.0);
	METALLIC = metal;
	AO = mix(1.0, orh.r, 0.6); AO_LIGHT_AFFECT = 0.0;
#ifdef NORMALMAP
#ifdef TRIPLANAR
	{   // bump from the height channel, per projection, in world space (no UVs); height 0–1 ≈ 1 cm of relief
		float e = 0.004; float k = 0.01 * nscale * inv_tile / e;
		float hx0 = texture(orh_tex, pyz).b, hx1 = texture(orh_tex, pyz + vec2(e, 0.0)).b, hx2 = texture(orh_tex, pyz + vec2(0.0, e)).b;
		float hy0 = texture(orh_tex, pxz).b, hy1 = texture(orh_tex, pxz + vec2(e, 0.0)).b, hy2 = texture(orh_tex, pxz + vec2(0.0, e)).b;
		float hz0 = texture(orh_tex, pxy).b, hz1 = texture(orh_tex, pxy + vec2(e, 0.0)).b, hz2 = texture(orh_tex, pxy + vec2(0.0, e)).b;
		vec3 g = vec3(0.0, -(hx2 - hx0), (hx1 - hx0)) * bw.x + vec3((hy1 - hy0), 0.0, (hy2 - hy0)) * bw.y + vec3((hz1 - hz0), -(hz2 - hz0), 0.0) * bw.z;
		vec3 nw = normalize(v_wn - (g - dot(g, v_wn) * v_wn) * k);
		NORMAL = normalize((VIEW_MATRIX * vec4(nw, 0.0)).xyz);
	}
#else
	NORMAL = sp_nmap(tbn, samp(normal_tex, suv, gx, gy, bm, suvB, gxB, gyB).rg, nscale);
#endif
#endif
	EMISSION = sp_out(col * emissive_intensity);
}
"""

## asphalt patch: 0–1 UV across the patch; tar-sealed edge band; grain world-space (tarred_gravel)
const PATCH := """
shader_type spatial;
render_mode depth_draw_opaque, cull_back;
%DEFINES%
%COMMON%
uniform sampler2D albedo_tex : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D orh_tex : hint_default_white, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D normal_tex : hint_normal, filter_linear_mipmap_anisotropic, repeat_enable;
uniform vec3 tint = vec3(1.0);
uniform float inv_tile = 0.4545;
uniform float lum_mean = 0.05;
uniform float band = 0.045;
uniform float depth_bias = 0.0004;
varying vec3 v_world;
void vertex() {
	v_world = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
	vec4 vp = MODELVIEW_MATRIX * vec4(VERTEX, 1.0); vp.xyz *= 1.0 - depth_bias;
	POSITION = PROJECTION_MATRIX * vp;
}
void fragment() {
	vec3 wp = v_world;
	vec2 wuv = wp.xz * inv_tile;
	vec2 f = UV;
	float e = min(min(f.x, 1.0 - f.x), min(f.y, 1.0 - f.y)) + sp_noise(wp * 2.5) * band * 0.25;
	float unit_uv = step(-0.001, min(f.x, f.y)) * step(max(f.x, f.y), 1.001);   // band only with a 0–1 patch UV
	float seal = (1.0 - smoothstep(band * 0.6, band, e)) * unit_uv;
	vec3 t0 = sp_lin(texture(albedo_tex, wuv).rgb);
	vec3 tx = t0 * (max(dot(t0, LUMA), 1e-4) / lum_mean);
	ALBEDO = sp_out(mix(tx * tint * sp_macro(wp, vec3(0.08, 0.3, 1.0)), vec3(0.022, 0.021, 0.02), seal * 0.85) * COLOR.rgb);
	ROUGHNESS = mix(texture(orh_tex, wuv).g * mix(1.0, 0.75, sp_wetness), 0.6, seal);
#ifdef NORMALMAP
	mat3 tbn = sp_tbn(normalize(NORMAL), VERTEX, vec2(wp.x, -wp.z));
	NORMAL = sp_nmap(tbn, texture(normal_tex, wuv).rg, mix(1.3, 0.15, seal));
#endif
}
"""

## London plane bark: photo scan for normal / roughness / detail, soft world-space mottle on top
const BARK := """
shader_type spatial;
render_mode cull_back;
%DEFINES%
%COMMON%
uniform sampler2D albedo_tex : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D orh_tex : hint_default_white, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D normal_tex : hint_normal, filter_linear_mipmap_anisotropic, repeat_enable;
uniform float inv_tile = 0.6667;
uniform float lum_mean = 0.1;
uniform vec3 c0 : source_color; uniform vec3 c1 : source_color; uniform vec3 c2 : source_color;
uniform float mottle = 1.0;
uniform float normal_scale = 0.7;
uniform float rough_mul = 1.0;
varying vec3 v_world;
void vertex() { v_world = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz; }
void fragment() {
	vec2 luv = UV * inv_tile; vec2 suv = vec2(luv.x, -luv.y);
	vec3 t = sp_lin(texture(albedo_tex, suv).rgb);
	float detail = pow(max(dot(t, LUMA), 1e-4) / lum_mean, 0.55);
	vec3 pw = v_world * vec3(1.0, 0.6, 1.0);
	float n1 = sp_noise(pw * 9.0) + sp_noise(pw * 21.0) * 0.35;
	float n2 = sp_noise(pw * 6.0 + vec3(13.1, 0.0, 7.7)) + sp_noise(pw * 17.0) * 0.3;
	vec3 col = mix(sp_lin(c0), sp_lin(c1), smoothstep(-0.15, 0.2, n1) * mottle);
	col = mix(col, sp_lin(c2), smoothstep(0.25, 0.55, n2) * 0.45 * mottle);
	float n3 = sp_noise(pw * 1.8 + vec3(5.3, 0.0, 2.1)) + sp_noise(pw * 4.2) * 0.3;
	col = mix(col, vec3(0.17, 0.18, 0.13), smoothstep(-0.2, 0.3, n3) * 0.72 * mottle);
	vec4 orh = texture(orh_tex, suv);
	ALBEDO = sp_out(col * detail * COLOR.rgb);
	ROUGHNESS = orh.g * rough_mul;
	AO = mix(1.0, orh.r, 0.6); AO_LIGHT_AFFECT = 0.0;
#ifdef NORMALMAP
	NORMAL = sp_nmap(sp_tbn(normalize(NORMAL), VERTEX, UV), texture(normal_tex, suv).rg, normal_scale);
#endif
}
"""



## interior mapping ("room behind the glass"): window atlas cells or the storefront image
const INTERIOR := """
shader_type spatial;
%DEFINES%
%COMMON%
uniform sampler2D atlas_tex : source_color, filter_linear_mipmap, repeat_disable;
uniform vec2 cells = vec2(8.0, 4.0);       // atlas: columns, rows (storefront: 1, 1)
uniform vec2 uv_scale = vec2(1.0);         // storefront: 1 / (4 m, 3 m)
uniform vec3 room = vec3(1.3, 2.3, 3.5);
uniform float day_dim = 0.45;
uniform float emissive_intensity = 0.5;
uniform vec3 tint : source_color = vec3(1.0);
varying vec3 v_world;
void vertex() { v_world = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz; }
vec3 cell_sample(vec2 cell, vec2 local, float lod) {
	vec2 a = (cell + local) / cells;
	return sp_lin(textureLod(atlas_tex, vec2(a.x, 1.0 - a.y), lod).rgb);
}
void fragment() {
	vec2 g = UV * uv_scale * cells;
	vec2 cell = floor(g);
	vec2 p = fract(g);
	mat3 tbn = sp_tbn(normalize(NORMAL), VERTEX, UV);
	vec3 V = normalize(-VERTEX);
	vec3 vt = normalize(vec3(dot(V, normalize(tbn[0])), dot(V, normalize(tbn[1])), dot(V, NORMAL)));
	vec3 r = -vt / room;
	float rz = min(r.z, -0.0001);
	float tX = (r.x > 0.0 ? 1.0 - p.x : p.x) / max(abs(r.x), 0.0001);
	float tY = (r.y > 0.0 ? 1.0 - p.y : p.y) / max(abs(r.y), 0.0001);
	float tZ = 1.0 / -rz;
	float tW = min(tX, tY);
	float t = min(tW, tZ);
	vec2 hit = p + r.xy * t;
	float depth = clamp(-r.z * t, 0.0, 1.0);
	vec2 cuv = clamp(hit, 0.004, 0.996);
	float lod = log2(max(length(fwidth(g)) * float(textureSize(atlas_tex, 0).x) / cells.x, 1.0));
	vec3 back = cell_sample(cell, cuv, lod);
	vec3 avg = cell_sample(cell, vec2(0.5), 5.0);
	float wall_k = tX < tY ? 0.62 : (r.y > 0.0 ? 0.85 : 0.42);
	vec3 side = avg * wall_k * mix(0.95, 0.6, depth);
	vec3 col = (tZ < tW ? back : side) * sp_lin(tint) * COLOR.rgb;
	ALBEDO = sp_out(col * day_dim);
	EMISSION = sp_out(col * emissive_intensity);
	ROUGHNESS = 0.05 + smoothstep(0.4, 0.9, sp_noise(v_world * 1.9) * 0.5 + 0.5) * 0.1;
	METALLIC = 0.0; SPECULAR = 0.5;
}
"""


## transparent overlays lying on the ground or a wall (markings, decal atlases): depth pulled toward the camera
## (Godot has no polygon offset) and blended; they never write depth.
const OVERLAY := """
shader_type spatial;
render_mode blend_mix, depth_draw_never, cull_back;
%DEFINES%
%COMMON%
uniform bool tiled = false;
uniform bool use_macro = false;
uniform bool oil_row = false;
uniform sampler2D map_tex : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform vec3 color : source_color = vec3(1.0);
uniform float uv_mul = 1.0;
uniform float rough = 0.8;
uniform float rough_wet = 0.8;
uniform float depth_bias = 0.0006;
varying vec3 v_world;
void vertex() {
	v_world = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
	vec4 vp = MODELVIEW_MATRIX * vec4(VERTEX, 1.0); vp.xyz *= 1.0 - depth_bias;
	POSITION = PROJECTION_MATRIX * vp;
}
void fragment() {
	vec2 u = UV * uv_mul;
	vec4 t = texture(map_tex, vec2(u.x, tiled ? -u.y : 1.0 - u.y));
	vec3 c = sp_lin(t.rgb) * sp_lin(color) * COLOR.rgb;
	if (use_macro) {
	c *= sp_macro(v_world, vec3(0.12, 0.2, 1.0));
	}
	ALBEDO = sp_out(c);
	ALPHA = t.a * COLOR.a;
	ALPHA_SCISSOR_THRESHOLD = 0.04;
	if (oil_row) {
	ROUGHNESS = (u.y > 0.75) ? 0.25 : 0.85;   // ground decal atlas: top row = oil cells, glossy
	} else {
	ROUGHNESS = mix(rough, rough_wet, sp_wetness);
	}
}
"""

## water: puddles (0–1 UV, soft noise edge) and running gutter water (flow along U)
const WATER := """
shader_type spatial;
render_mode blend_mix, depth_draw_never, cull_back, specular_schlick_ggx;
%DEFINES%
%COMMON%
uniform bool puddle = false;
uniform bool use_flow_map = false;
uniform sampler2D ripple_tex : hint_normal, filter_linear_mipmap, repeat_enable;
uniform sampler2D flow_tex : hint_default_black, filter_linear, repeat_enable;
uniform vec3 color : source_color = vec3(0.06, 0.08, 0.09);
uniform vec2 flow_dir = vec2(1.0, 0.0);
uniform float flow_speed = 0.25;
uniform float ripple = 0.25;
uniform float reflect_k = 0.65;       // the JS envMapIntensity
uniform vec3 mirror_color = vec3(0.16, 0.17, 0.19);   // linear; finishing may set it from the sky / time of day
uniform float depth_bias = 0.0008;
varying vec3 v_world;
void vertex() {
	v_world = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
	vec4 vp = MODELVIEW_MATRIX * vec4(VERTEX, 1.0); vp.xyz *= 1.0 - depth_bias;
	POSITION = PROJECTION_MATRIX * vp;
}
void fragment() {
	vec2 dir = flow_dir;
	if (use_flow_map) {
	dir = texture(flow_tex, UV).xy * 2.0 - 1.0;
	}
	vec2 base = puddle ? UV * 2.0 : UV;
	vec2 off = dir * TIME * flow_speed;
	vec2 rg = mix(texture(ripple_tex, base * 0.9 + off).rg, texture(ripple_tex, base * 1.7 - off * 0.6 + vec2(0.37, 0.71)).rg, 0.5);
#ifdef NORMALMAP
	NORMAL = sp_nmap(sp_tbn(normalize(NORMAL), VERTEX, UV), rg, ripple);
#endif
	float fres = pow(1.0 - clamp(dot(normalize(NORMAL), normalize(-VERTEX)), 0.0, 1.0), 4.0);
	float shape = 1.0;
	float a0 = 0.7;
	if (puddle) {
	vec2 q = (UV - 0.5) * vec2(1.7, 2.2);
	float d = length(q) + sp_noise(vec3(UV * vec2(2.2, 3.4), 1.7)) * 0.38 + sp_noise(vec3(UV * vec2(6.0, 9.0), 4.1)) * 0.1;
	shape = pow(1.0 - smoothstep(0.2, 1.0, d), 1.5);
	a0 = 0.6;
	}
	ALBEDO = sp_out(sp_lin(color) * COLOR.rgb);
	// Godot has no SSR on transparent surfaces, so the engine's reflection would mirror only the open sky (a pale
	// sheet at grazing angles). Its sky reflection is turned down (rough, low F0) and the film adds its own dim mirror
	// tone instead: what a street puddle mostly reflects is facades, cars and haze, not bright sky.
	ALPHA = shape * mix(a0, 0.9, fres);
	ALPHA_SCISSOR_THRESHOLD = 0.03;
	ROUGHNESS = 0.55;
	METALLIC = 0.0;
	SPECULAR = 0.15;
	EMISSION = sp_out(mirror_color * fres * reflect_k / 0.65);
}
"""

## leaf / twig cards: colour in RGB, coverage in A. Medium/high: screen-space dithered cut (TAA resolves it);
## low (FXAA): a hard alpha test on an edge rebuilt from the alpha gradient so far mips keep the leaf outline.
## Back-lit warmth and a warm grey-brown fill are computed here (no BACKLIGHT), so both renderers match.
const CARD := """
shader_type spatial;
render_mode cull_disabled, depth_draw_opaque;
%DEFINES%
%COMMON%
uniform sampler2D card_tex : source_color, filter_linear_mipmap_anisotropic, repeat_disable;
uniform float rough = 0.8;
uniform float translucent = 1.0;
uniform float fill = 0.22;
uniform float diffuse = 1.0;
uniform vec3 fill_tint = vec3(0.55, 0.42, 0.3);   // leaves: warm floor; bare twigs: neutral grey-brown (no autumn glow)
varying vec3 v_world;
void vertex() { v_world = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz; }
void fragment() {
	vec2 u = vec2(UV.x, 1.0 - UV.y);
#ifdef LOWTIER
	float a = texture(card_tex, u, -1.0).a;
	float cov = clamp((a - 0.5) / max(fwidth(a), 1e-4) + 0.5, 0.0, 1.0);
	if (cov < 0.5) discard;
#else
	float a = texture(card_tex, u).a;
	float ign = fract(52.9829189 * fract(dot(FRAGCOORD.xy, vec2(0.06711056, 0.00583715))));
	if (a < ign * 0.5 + 0.25) discard;
#endif
	vec3 c = sp_lin(texture(card_tex, u).rgb) * COLOR.rgb;
	ALBEDO = sp_out(c * diffuse);
	ROUGHNESS = rough;
	vec3 warm = c * fill_tint * fill;     // grey-brown floor: shade sides never go navy
	vec3 V = normalize(CAMERA_POSITION_WORLD - v_world);
	float back = pow(max(dot(-V, normalize(sp_sun_dir)), 0.0), 3.0);
	EMISSION = sp_out(c * sp_sun_color * back * sp_translucency * translucent + warm);
}
"""

## textured colour × tint × instance/vertex colour, with optional normal map, alpha cut, macro, streaks, emission map
## and depth pull (manhole, storm drain, awning, wood, cloth, denim, plate, sign atlases)
const TEXCOL := """
shader_type spatial;
%DEFINES%
#ifdef DOUBLE
render_mode cull_disabled;
#endif
%COMMON%
uniform bool tiled = false;
uniform bool use_normal = false;
uniform bool use_emission = false;
uniform sampler2D map_tex : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D normal_tex : hint_normal, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D emission_tex : source_color, hint_default_black, filter_linear_mipmap, repeat_enable;
uniform vec3 color : source_color = vec3(1.0);
uniform vec2 uv_mul = vec2(1.0);
uniform float rough = 0.85;
uniform float metal = 0.0;
uniform float normal_scale = 1.0;
uniform float depth_bias = 0.0;
uniform vec3 macro_p = vec3(0.0, 0.8, 1.0);
uniform float streak_amt = 0.0;
uniform float alpha_cut = 0.5;
uniform float emissive_intensity = 0.0;
varying vec3 v_world;
void vertex() {
	v_world = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
	vec4 vp = MODELVIEW_MATRIX * vec4(VERTEX, 1.0); vp.xyz *= 1.0 - depth_bias;
	POSITION = PROJECTION_MATRIX * vp;
}
void fragment() {
	vec2 u = UV * uv_mul;
	vec2 s = vec2(u.x, tiled ? -u.y : 1.0 - u.y);
	vec4 t = texture(map_tex, s);
	vec3 c = sp_lin(t.rgb) * sp_lin(color) * COLOR.rgb;
	if (macro_p.x > 0.0) c *= sp_macro(v_world, macro_p);
	if (streak_amt > 0.0) {
	c *= 1.0 - sp_streaks(v_world, 1.2) * streak_amt;
	}
	ALBEDO = sp_out(c);
	ROUGHNESS = rough;
	METALLIC = metal;
#ifdef ALPHACUT
	ALPHA = t.a;
	ALPHA_SCISSOR_THRESHOLD = alpha_cut;
#endif
#ifdef NORMALMAP
	if (use_normal) NORMAL = sp_nmap(sp_tbn(normalize(NORMAL), VERTEX, u), texture(normal_tex, s).rg, normal_scale);
#endif
	if (use_emission) {
	EMISSION = sp_out(sp_lin(texture(emission_tex, s).rgb) * emissive_intensity);
	}
}
"""

## one shader for the small solid materials: painted steel with world-space rust and grime, window glass with
## smudges, tinted emissive heads (emission = colour × instance colour × emissive_intensity), and plain coloured parts
const SOLID := """
shader_type spatial;
%COMMON%
uniform vec3 color : source_color = vec3(0.5);
uniform float metal = 0.0;
uniform float rough = 0.55;
uniform float rust = 0.0;
uniform float grime = 0.0;
uniform float smudge = 0.0;
uniform float specular = 0.5;
uniform float emissive_intensity = 0.0;
varying vec3 v_world;
void vertex() { v_world = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz; }
void fragment() {
	vec3 wp = v_world;
	vec3 c = sp_lin(color) * COLOR.rgb;
	float r = 0.0; float g = 0.0; float ro = rough;
	if (rust > 0.0) {
		r = smoothstep(0.62, 0.8, sp_noise(wp * 6.0) * 0.5 + 0.5 + sp_noise(wp * 23.0) * 0.15) * rust;
		g = (sp_noise(wp * vec3(2.0, 0.4, 2.0)) * 0.5 + 0.5) * grime;
		ro = mix(rough + g * 0.3, 0.95, r);
	}
	if (smudge > 0.0) ro += smoothstep(0.3, 0.9, sp_noise(wp * 1.7) * 0.5 + 0.5) * smudge;
	ALBEDO = sp_out(mix(c * (1.0 - g), vec3(0.32, 0.16, 0.08), r));
	ROUGHNESS = ro;
	METALLIC = mix(metal, 0.0, r);
	SPECULAR = specular;
	EMISSION = sp_out(c * emissive_intensity);
}
"""
