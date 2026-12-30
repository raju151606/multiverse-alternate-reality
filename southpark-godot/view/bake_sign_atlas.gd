## Bakes the buildings sign atlas (business names via the names table, generic trades, neon, ghost signs) to
## res://assets/signs/buildings_signs.png with the same drawing code buildings.gd falls back to. The PNG is committed and
## imported VRAM-compressed with mipmaps (assets/signs/buildings_signs.png.import), so every tier and every export
## loads the same pixels with no run-time compression. Re-run after changing SIGN_DEFS or the names:
##   xvfb-run -a godot --path . -s res://view/bake_sign_atlas.gd && godot --headless --path . --import
## (needs a real renderer to draw the SubViewport: not --headless).
extends SceneTree

func _initialize() -> void:
	var b: Node3D = load("res://view/buildings.gd").new()
	root.add_child(b)
	b._draw_sign_atlas()
	for i in 3: await process_frame
	await RenderingServer.frame_post_draw
	var img: Image = b.sign_vp.get_texture().get_image()
	img.convert(Image.FORMAT_RGBA8)
	var out := ProjectSettings.globalize_path(b.SIGN_PNG)
	var err := img.save_png(out)
	print("bake_sign_atlas: %s %dx%d (%s)" % [out, img.get_width(), img.get_height(), error_string(err)])
	quit(0 if err == OK else 1)
