#!/usr/bin/env node
/** Verify or diff temporal-llm reasoning traces exported from time-llm.
 *   node scripts/verify-temporal-trace.mjs verify trace.json [rerun.json]
 *   node scripts/verify-temporal-trace.mjs diff original.json whatif.json
 * Loads the TypeScript core through Vite (a dev dependency of retrace).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const [cmd, a, b] = process.argv.slice(2);
if (!((cmd === 'verify' && a) || (cmd === 'diff' && a && b))) {
  console.error('usage: verify <trace.json> [rerun.json] | diff <original.json> <whatif.json>');
  process.exit(2);
}
const load = (p) => JSON.parse(readFileSync(p, 'utf8'));
const server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
try {
  const { diffTemporalTraces, replayTemporalTrace, verifyTemporalTrace } = await server.ssrLoadModule('/src/core/temporalTrace.ts');
  if (cmd === 'verify') {
    const res = b ? replayTemporalTrace(load(a), load(b)) : verifyTemporalTrace(load(a));
    console.log(JSON.stringify(res, null, 2));
    process.exitCode = res.ok ? 0 : 1;
  } else {
    console.log(JSON.stringify(diffTemporalTraces(load(a), load(b)), null, 2));
  }
} finally {
  await server.close();
}
