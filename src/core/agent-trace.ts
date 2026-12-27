import { canonicalize } from './canonical';
import { GENESIS, sha256, hashValue } from './hash';

export interface AgentRunStepInput {
  name: string;
  input: unknown;
  output: unknown;
  policy?: string;
}
export interface AgentRunStep {
  index: number; name: string; inputHash: string; outputHash: string;
  policy: string | null; previousHash: string; hash: string;
}
export interface AgentRunTrace {
  schema: 'retrace-agent-run/1'; runId: string; provider: string; model: string;
  recordedAt: string; steps: AgentRunStep[]; rootHash: string;
}
export interface AgentRunVerification { ok: boolean; divergedAt: number | null; reason: string | null; }

function stepHash(previousHash: string, step: Omit<AgentRunStep, 'hash'>): string {
  return sha256(previousHash + '|' + canonicalize(step));
}
function nonEmpty(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || value.trim().length === 0) throw new TypeError(label + ' must be a non-empty string');
}

/** Stores digests, not raw prompts or responses. recordedAt is excluded from hashes. */
export function createAgentRunTrace(args: {
  runId: string; provider: string; model: string; recordedAt?: string; steps: AgentRunStepInput[];
}): AgentRunTrace {
  nonEmpty(args.runId, 'runId'); nonEmpty(args.provider, 'provider'); nonEmpty(args.model, 'model');
  if (!Array.isArray(args.steps)) throw new TypeError('steps must be an array');
  let previousHash = GENESIS;
  const steps = args.steps.map((source, index) => {
    nonEmpty(source.name, 'step name');
    const partial: Omit<AgentRunStep, 'hash'> = {
      index, name: source.name, inputHash: hashValue(source.input), outputHash: hashValue(source.output),
      policy: source.policy ?? null, previousHash,
    };
    const hash = stepHash(previousHash, partial);
    previousHash = hash;
    return { ...partial, hash };
  });
  return {
    schema: 'retrace-agent-run/1', runId: args.runId, provider: args.provider, model: args.model,
    recordedAt: args.recordedAt ?? new Date(0).toISOString(), steps, rootHash: previousHash,
  };
}

/** Verifies every step digest link and the final root hash. */
export function verifyAgentRunTrace(trace: AgentRunTrace): AgentRunVerification {
  if (!trace || trace.schema !== 'retrace-agent-run/1' || !Array.isArray(trace.steps)) {
    return { ok: false, divergedAt: 0, reason: 'invalid trace schema' };
  }
  let previousHash = GENESIS;
  for (let index = 0; index < trace.steps.length; index += 1) {
    const step = trace.steps[index];
    if (step.index !== index) return { ok: false, divergedAt: index, reason: 'step index mismatch' };
    if (step.previousHash !== previousHash) return { ok: false, divergedAt: index, reason: 'previous hash mismatch' };
    const { hash, ...partial } = step;
    if (stepHash(previousHash, partial) !== hash) return { ok: false, divergedAt: index, reason: 'step hash mismatch' };
    previousHash = hash;
  }
  if (previousHash !== trace.rootHash) return { ok: false, divergedAt: trace.steps.length, reason: 'root hash mismatch' };
  return { ok: true, divergedAt: null, reason: null };
}

/** Compares runs to locate divergence; it does not rerun an LLM or guarantee identical generations. */
export function compareAgentRunTraces(recorded: AgentRunTrace, candidate: AgentRunTrace): AgentRunVerification {
  const integrity = verifyAgentRunTrace(recorded);
  if (!integrity.ok) return integrity;
  const candidateIntegrity = verifyAgentRunTrace(candidate);
  if (!candidateIntegrity.ok) return candidateIntegrity;
  if (recorded.provider !== candidate.provider || recorded.model !== candidate.model) {
    return { ok: false, divergedAt: 0, reason: 'provider or model differs' };
  }
  for (let index = 0; index < Math.max(recorded.steps.length, candidate.steps.length); index += 1) {
    const a = recorded.steps[index], b = candidate.steps[index];
    if (!a || !b || a.name !== b.name || a.inputHash !== b.inputHash || a.outputHash !== b.outputHash || a.policy !== b.policy) {
      return { ok: false, divergedAt: index, reason: 'run step differs' };
    }
  }
  return { ok: true, divergedAt: null, reason: null };
}
