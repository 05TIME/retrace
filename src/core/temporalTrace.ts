/**
 * Temporal LLM reasoning traces ("temporal-llm"), produced by time-llm's
 * src/timellm_trace emitter. Same canonical JSON, step hash, genesis and root
 * hash as the triage traces in ./trace.ts, so a trace can be checked step by step.
 *
 * step hash = sha256(prevHash + '|' + canonicalize({ index, name, input, output }))
 */
import { canonicalize } from './canonical';
import { GENESIS, sha256 } from './hash';

export const TEMPORAL_TRACE_KIND = 'temporal-llm';
export const TEMPORAL_TRACE_VERSION = 'retrace-temporal/1';
/** Trace versions this verifier understands. */
export const SUPPORTED_TEMPORAL_VERSIONS: readonly string[] = [TEMPORAL_TRACE_VERSION];

export interface TemporalTraceStep {
  index: number;
  name: string;
  input: unknown;
  output: unknown;
  prevHash: string;
  hash: string;
}

export interface TemporalTrace {
  kind: typeof TEMPORAL_TRACE_KIND;
  version: string;
  operation: string;
  label?: string | null;
  seed: number;
  checkpointHash: string | null;
  weightsHash: string;
  inputHash: string;
  steps: TemporalTraceStep[];
  rootHash: string;
}

export type StepStatus = 'Verified' | 'Mismatch';

export interface TemporalStepResult {
  index: number;
  name: string | null;
  status: StepStatus;
  reason: string | null;
}

export interface TemporalVerifyResult {
  ok: boolean;
  kind: string | null;
  version: string | null;
  steps: TemporalStepResult[];
  root: StepStatus;
  /** First intermediate step whose hash does not recompute (or null). */
  firstDiverged: { index: number; name: string | null; reason: string } | null;
  errors: string[];
}

const HEX64 = /^[0-9a-f]{64}$/;

export function temporalStepHash(prevHash: string, index: number, name: string, input: unknown, output: unknown): string {
  return sha256(prevHash + '|' + canonicalize({ index, name, input, output }));
}

export function isTemporalTrace(v: unknown): v is TemporalTrace {
  const t = v as TemporalTrace;
  return !!t && typeof t === 'object' && t.kind === TEMPORAL_TRACE_KIND && Array.isArray(t.steps)
    && typeof t.rootHash === 'string';
}

/** Floats must never appear in a hashed payload: they are quantized to integers by the emitter. */
function findFloat(v: unknown, path: string): string | null {
  if (typeof v === 'number') return Number.isInteger(v) ? null : path;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) {
      const f = findFloat(v[i], `${path}[${i}]`);
      if (f) return f;
    }
    return null;
  }
  if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const f = findFloat(x, `${path}.${k}`);
      if (f) return f;
    }
  }
  return null;
}

/** Verifies an imported temporal-llm trace: every step hash, the chain links and the root. */
export function verifyTemporalTrace(raw: unknown): TemporalVerifyResult {
  const errors: string[] = [];
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { ok: false, kind: null, version: null, steps: [], root: 'Mismatch', firstDiverged: null, errors: ['trace is not valid JSON'] };
    }
  }
  const trace = parsed as Partial<TemporalTrace> | null;
  if (!trace || typeof trace !== 'object') {
    return { ok: false, kind: null, version: null, steps: [], root: 'Mismatch', firstDiverged: null, errors: ['not a trace object'] };
  }
  if (trace.kind !== TEMPORAL_TRACE_KIND) errors.push(`unexpected kind: ${String(trace.kind)}`);
  if (typeof trace.version !== 'string' || !SUPPORTED_TEMPORAL_VERSIONS.includes(trace.version)) {
    errors.push(`unsupported temporal trace version: ${String(trace.version)}`);
  }
  const steps = Array.isArray(trace.steps) ? trace.steps : [];
  if (!Array.isArray(trace.steps)) errors.push('steps missing');

  const results: TemporalStepResult[] = [];
  let first: TemporalVerifyResult['firstDiverged'] = null;
  let prev = GENESIS;
  steps.forEach((s, i) => {
    let reason: string | null = null;
    try {
      if (!s || typeof s !== 'object') reason = 'malformed step';
      else if (s.index !== i) reason = 'index mismatch';
      else if (s.prevHash !== prev) reason = 'prevHash mismatch';
      else {
        const f = findFloat(s.input, 'input') ?? findFloat(s.output, 'output');
        if (f) reason = `non-integer number at ${f}`;
        else if (temporalStepHash(prev, i, s.name, s.input, s.output) !== s.hash) reason = 'step hash mismatch';
      }
    } catch (e) {
      reason = `cannot canonicalize step: ${(e as Error).message}`;
    }
    if (reason && !first) first = { index: i, name: s?.name ?? null, reason };
    results.push({ index: i, name: s?.name ?? null, status: reason ? 'Mismatch' : 'Verified', reason });
    // Continue from the recorded hash, so each later step is judged on its own content.
    prev = typeof s?.hash === 'string' ? s.hash : '';
  });

  let root: StepStatus = 'Verified';
  if (typeof trace.rootHash !== 'string' || !HEX64.test(trace.rootHash)) {
    root = 'Mismatch';
    errors.push('rootHash missing or malformed');
  } else if (steps.length === 0 ? trace.rootHash !== GENESIS : prev !== trace.rootHash) {
    root = 'Mismatch';
  }
  if (steps.length > 0 && trace.inputHash !== undefined) {
    const inputStep = steps.find((s) => s?.name === 'input');
    if (inputStep) {
      try {
        if (sha256(canonicalize(inputStep.output)) !== trace.inputHash) errors.push('inputHash does not match the input step');
      } catch {
        errors.push('inputHash cannot be checked');
      }
    }
  }
  return {
    ok: errors.length === 0 && first === null && root === 'Verified',
    kind: typeof trace.kind === 'string' ? trace.kind : null,
    version: typeof trace.version === 'string' ? trace.version : null,
    steps: results,
    root,
    firstDiverged: first,
    errors,
  };
}

/**
 * Replay check: compares a recorded trace with a re-run trace of the same input
 * (for example emitted again by Python). Both chains are verified first.
 */
export interface TemporalReplayResult {
  ok: boolean;
  recorded: TemporalVerifyResult;
  rerun: TemporalVerifyResult;
  steps: { index: number; name: string | null; status: StepStatus }[];
  firstDiverged: number | null;
  rootMatch: boolean;
}

export function replayTemporalTrace(recorded: TemporalTrace, rerun: TemporalTrace): TemporalReplayResult {
  const a = verifyTemporalTrace(recorded);
  const b = verifyTemporalTrace(rerun);
  const steps: TemporalReplayResult['steps'] = [];
  let first: number | null = null;
  const n = Math.max(recorded.steps?.length ?? 0, rerun.steps?.length ?? 0);
  for (let i = 0; i < n; i++) {
    const x = recorded.steps?.[i];
    const y = rerun.steps?.[i];
    const same = !!x && !!y && x.hash === y.hash && x.name === y.name;
    steps.push({ index: i, name: x?.name ?? y?.name ?? null, status: same ? 'Verified' : 'Mismatch' });
    if (!same && first === null) first = i;
  }
  const rootMatch = recorded.rootHash === rerun.rootHash;
  return { ok: a.ok && b.ok && first === null && rootMatch, recorded: a, rerun: b, steps, firstDiverged: first, rootMatch };
}

export interface TemporalStepDiff {
  name: string;
  occurrence: number;
  status: 'same' | 'changed' | 'only-in-original' | 'only-in-what-if';
  changedFields: string[];
}

export interface TemporalWhatIfDiff {
  originalVerified: boolean;
  whatIfVerified: boolean;
  sameProvenance: boolean;
  sameInput: boolean;
  rootChanged: boolean;
  firstChangedStep: string | null;
  steps: TemporalStepDiff[];
  outputTokens: { before: unknown; after: unknown; changed: boolean } | null;
  causalityRanking: { before: unknown; after: unknown; changed: boolean } | null;
}

const key = (s: TemporalTraceStep, counts: Map<string, number>) => {
  const n = counts.get(s.name) ?? 0;
  counts.set(s.name, n + 1);
  return `${s.name}#${n}`;
};

function contentHash(s: TemporalTraceStep | undefined): string | null {
  return s ? canonicalize({ name: s.name, input: s.input, output: s.output }) : null;
}

function changedFields(a: TemporalTraceStep, b: TemporalTraceStep): string[] {
  const out: string[] = [];
  if (canonicalize(a.input ?? null) !== canonicalize(b.input ?? null)) out.push('input');
  const ao = (a.output ?? {}) as Record<string, unknown>;
  const bo = (b.output ?? {}) as Record<string, unknown>;
  if (ao && bo && typeof ao === 'object' && typeof bo === 'object' && !Array.isArray(ao) && !Array.isArray(bo)) {
    for (const k of [...new Set([...Object.keys(ao), ...Object.keys(bo)])].sort()) {
      if (canonicalize(ao[k] ?? null) !== canonicalize(bo[k] ?? null)) out.push(k);
    }
  } else if (canonicalize(a.output ?? null) !== canonicalize(b.output ?? null)) {
    out.push('output');
  }
  return out;
}

/**
 * What-if diff between two temporal traces, e.g. predict_future vs the
 * counterfactual produced by manipulate_time. Steps are matched by name, and
 * their content is compared independently of chain position, so an inserted
 * step does not make every later step look changed.
 */
export function diffTemporalTraces(original: TemporalTrace, whatIf: TemporalTrace): TemporalWhatIfDiff {
  const ca = new Map<string, number>();
  const cb = new Map<string, number>();
  const ma = new Map<string, TemporalTraceStep>();
  const mb = new Map<string, TemporalTraceStep>();
  for (const s of original.steps ?? []) ma.set(key(s, ca), s);
  for (const s of whatIf.steps ?? []) mb.set(key(s, cb), s);
  const order = [...ma.keys(), ...[...mb.keys()].filter((k) => !ma.has(k))];
  const steps: TemporalStepDiff[] = [];
  let firstChanged: string | null = null;
  for (const k of order) {
    const a = ma.get(k);
    const b = mb.get(k);
    const [name, occ] = [k.slice(0, k.lastIndexOf('#')), Number(k.slice(k.lastIndexOf('#') + 1))];
    let status: TemporalStepDiff['status'];
    let fields: string[] = [];
    if (a && b) {
      const same = contentHash(a) === contentHash(b);
      status = same ? 'same' : 'changed';
      if (!same) fields = changedFields(a, b);
    } else status = a ? 'only-in-original' : 'only-in-what-if';
    if (status !== 'same' && firstChanged === null && name !== 'provenance') firstChanged = name;
    steps.push({ name, occurrence: occ, status, changedFields: fields });
  }
  const pick = (t: TemporalTrace, name: string, field: string) => {
    const s = (t.steps ?? []).find((x) => x.name === name);
    return s ? ((s.output ?? {}) as Record<string, unknown>)[field] ?? null : null;
  };
  const pair = (name: string, field: string) => {
    const before = pick(original, name, field);
    const after = pick(whatIf, name, field);
    return { before, after, changed: canonicalize(before) !== canonicalize(after) };
  };
  return {
    originalVerified: verifyTemporalTrace(original).ok,
    whatIfVerified: verifyTemporalTrace(whatIf).ok,
    sameProvenance: contentHash(ma.get('provenance#0')) === contentHash(mb.get('provenance#0')),
    sameInput: contentHash(ma.get('input#0')) === contentHash(mb.get('input#0')),
    rootChanged: original.rootHash !== whatIf.rootHash,
    firstChangedStep: firstChanged,
    steps,
    outputTokens: pair('output', 'outputTokenIds'),
    causalityRanking: pair('causality', 'ranking'),
  };
}
