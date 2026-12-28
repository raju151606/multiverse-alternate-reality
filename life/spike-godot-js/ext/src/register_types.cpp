#include <gdextension_interface.h>
#include <godot_cpp/core/class_db.hpp>
#include <godot_cpp/core/defs.hpp>
#include <godot_cpp/godot.hpp>
#include "quickjs_host.h"
using namespace godot;
static void init_mod(ModuleInitializationLevel l) { if (l == MODULE_INITIALIZATION_LEVEL_SCENE) GDREGISTER_CLASS(QuickJSHost); }
static void term_mod(ModuleInitializationLevel) {}
extern "C" GDExtensionBool GDE_EXPORT quickjs_host_init(GDExtensionInterfaceGetProcAddress p, GDExtensionClassLibraryPtr lib, GDExtensionInitialization *init) {
	GDExtensionBinding::InitObject o(p, lib, init);
	o.register_initializer(init_mod);
	o.register_terminator(term_mod);
	o.set_minimum_library_initialization_level(MODULE_INITIALIZATION_LEVEL_SCENE);
	return o.init();
}
