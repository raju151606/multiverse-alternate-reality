import { runTest } from '../core/core.mjs';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const t0 = performance.now(); const r = runTest(42, 10000); const ms = performance.now() - t0;
console.log('node ESM  ', r, ms.toFixed(1) + 'ms');
// classic bundle in a fresh context
const ctx = vm.createContext({}); vm.runInContext(readFileSync(new URL('../core/core.bundle.js', import.meta.url), 'utf8'), ctx);
console.log('node bundle', vm.runInContext('SpikeCore.runTest(42,10000)', ctx));
