#include "quickjs_host.h"
#include <godot_cpp/core/class_db.hpp>
using namespace godot;

void QuickJSHost::_bind_methods() {
	ClassDB::bind_method(D_METHOD("eval", "code", "filename"), &QuickJSHost::eval);
	ClassDB::bind_method(D_METHOD("memory_usage"), &QuickJSHost::memory_usage);
	ClassDB::bind_method(D_METHOD("engine_version"), &QuickJSHost::engine_version);
}
QuickJSHost::QuickJSHost() {
	rt = JS_NewRuntime();
	JS_SetMemoryLimit(rt, 256 * 1024 * 1024);
	JS_SetMaxStackSize(rt, 1024 * 1024);
	ctx = JS_NewContext(rt);
}
QuickJSHost::~QuickJSHost() {
	if (ctx) JS_FreeContext(ctx);
	if (rt) JS_FreeRuntime(rt);
}
static String take_string(JSContext *ctx, JSValue v) {
	const char *s = JS_ToCString(ctx, v);
	String out = s ? String::utf8(s) : String("<non-string>");
	if (s) JS_FreeCString(ctx, s);
	JS_FreeValue(ctx, v);
	return out;
}
// Evaluates a classic script; returns the completion value as a string, or "ERROR: ..." on exception.
String QuickJSHost::eval(const String &code, const String &filename) {
	CharString src = code.utf8();
	CharString fn = filename.utf8();
	JSValue r = JS_Eval(ctx, src.get_data(), src.length(), fn.get_data(), JS_EVAL_TYPE_GLOBAL);
	if (JS_IsException(r)) {
		JSValue ex = JS_GetException(ctx);
		return String("ERROR: ") + take_string(ctx, ex);
	}
	return take_string(ctx, r);
}
Dictionary QuickJSHost::memory_usage() {
	JSMemoryUsage u;
	JS_ComputeMemoryUsage(rt, &u);
	Dictionary d;
	d["malloc_size"] = (int64_t)u.malloc_size;
	d["memory_used_size"] = (int64_t)u.memory_used_size;
	d["obj_count"] = (int64_t)u.obj_count;
	return d;
}
String QuickJSHost::engine_version() { return String("QuickJS-ng ") + String(JS_GetVersion()); }
