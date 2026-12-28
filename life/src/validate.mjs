// A minimal JSON Schema (draft 2020-12) checker: enough of the vocabulary for life/schema/.
// Supported: $ref (local "#/..." and "<file>#/..." between registered schemas), $defs, type, enum,
// const, properties, required, additionalProperties, items, prefixItems-free arrays, minItems,
// uniqueItems, pattern, minLength, minimum, maximum, oneOf, anyOf, allOf, if/then.
// Unknown keywords are ignored (as the spec allows for annotations).

function typeOk(t, v) {
  switch (t) {
    case 'object': return v !== null && typeof v === 'object' && !Array.isArray(v);
    case 'array': return Array.isArray(v);
    case 'string': return typeof v === 'string';
    case 'integer': return Number.isSafeInteger(v);
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'boolean': return typeof v === 'boolean';
    case 'null': return v === null;
    default: return false;
  }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function createValidator(schemas) {
  const byId = {};
  for (const s of schemas) byId[s.$id] = s;

  function resolve(ref, base) {
    const [file, frag = ''] = ref.split('#');
    let root = file ? byId[file] : base;
    if (!root) throw new Error('validate: unknown schema ' + file);
    let node = root;
    for (const part of frag.split('/').filter(Boolean)) node = node[part.replace(/~1/g, '/').replace(/~0/g, '~')];
    if (node === undefined) throw new Error('validate: bad $ref ' + ref);
    return { node, root };
  }

  function check(schema, v, path, root, errs) {
    if (schema === true) return;
    if (schema === false) { errs.push(path + ': not allowed'); return; }
    if (schema.$ref) { const r = resolve(schema.$ref, root); check(r.node, v, path, r.root, errs); }
    if (schema.type) {
      const ts = Array.isArray(schema.type) ? schema.type : [schema.type];
      if (!ts.some(t => typeOk(t, v))) { errs.push(path + ': expected ' + ts.join('|')); return; }
    }
    if (schema.const !== undefined && !same(schema.const, v)) errs.push(path + ': must be ' + JSON.stringify(schema.const));
    if (schema.enum && !schema.enum.some(e => same(e, v))) errs.push(path + ': must be one of ' + schema.enum.join(', '));
    if (typeof v === 'string') {
      if (schema.minLength !== undefined && v.length < schema.minLength) errs.push(path + ': too short');
      if (schema.pattern && !new RegExp(schema.pattern, 'u').test(v)) errs.push(path + ': does not match ' + schema.pattern);
    }
    if (typeof v === 'number') {
      if (schema.minimum !== undefined && v < schema.minimum) errs.push(path + ': below ' + schema.minimum);
      if (schema.maximum !== undefined && v > schema.maximum) errs.push(path + ': above ' + schema.maximum);
    }
    if (Array.isArray(v)) {
      if (schema.minItems !== undefined && v.length < schema.minItems) errs.push(path + ': needs at least ' + schema.minItems + ' items');
      if (schema.uniqueItems && new Set(v.map(x => JSON.stringify(x))).size !== v.length) errs.push(path + ': items must be unique');
      if (schema.items) v.forEach((x, i) => check(schema.items, x, path + '/' + i, root, errs));
    }
    if (typeOk('object', v)) {
      for (const k of schema.required ?? []) if (!(k in v)) errs.push(path + ': missing ' + k);
      const props = schema.properties ?? {};
      for (const k of Object.keys(v)) {
        if (props[k] !== undefined) check(props[k], v[k], path + '/' + k, root, errs);
        else if (schema.additionalProperties !== undefined) check(schema.additionalProperties, v[k], path + '/' + k, root, errs);
      }
    }
    for (const s of schema.allOf ?? []) check(s, v, path, root, errs);
    if (schema.anyOf && !schema.anyOf.some(s => { const e = []; check(s, v, path, root, e); return e.length === 0; })) errs.push(path + ': matches none of anyOf');
    if (schema.oneOf) {
      const n = schema.oneOf.filter(s => { const e = []; check(s, v, path, root, e); return e.length === 0; }).length;
      if (n !== 1) errs.push(path + ': must match exactly one of oneOf (matched ' + n + ')');
    }
    if (schema.if) {
      const e = []; check(schema.if, v, path, root, e);
      if (e.length === 0 && schema.then) check(schema.then, v, path, root, errs);
      else if (e.length !== 0 && schema.else) check(schema.else, v, path, root, errs);
    }
  }

  /** Returns a list of error strings (empty = valid). */
  return function validate(schemaId, value) {
    const root = byId[schemaId];
    if (!root) throw new Error('validate: unknown schema ' + schemaId);
    const errs = [];
    check(root, value, '', root, errs);
    return errs;
  };
}
