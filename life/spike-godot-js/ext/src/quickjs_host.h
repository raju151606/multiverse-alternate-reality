#pragma once
#include <godot_cpp/classes/ref_counted.hpp>
#include <godot_cpp/variant/dictionary.hpp>
#include <godot_cpp/variant/string.hpp>
extern "C" {
#include "quickjs.h"
}
namespace godot {
// Minimal QuickJS-ng host: one runtime + one context per instance. No Godot API is exposed to JS.
class QuickJSHost : public RefCounted {
	GDCLASS(QuickJSHost, RefCounted)
	JSRuntime *rt = nullptr;
	JSContext *ctx = nullptr;
protected:
	static void _bind_methods();
public:
	QuickJSHost();
	~QuickJSHost();
	String eval(const String &code, const String &filename);
	Dictionary memory_usage();
	String engine_version();
};
}
