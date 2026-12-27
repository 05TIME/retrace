import { describe, expect, it } from 'vitest';
import { createAgentRunTrace, verifyAgentRunTrace, compareAgentRunTraces } from '../src/core/agent-trace';
const steps = [
  { name: 'prompt-build', input: { task: 'classify', b: 2, a: 1 }, output: { promptHashInput: 'stable' }, policy: 'prompt-v1' },
  { name: 'provider-response', input: { provider: 'grokbot', requestId: 'req-1' }, output: { proposal: { category: 'security' } }, policy: 'schema-v1' },
  { name: 'timeoe-validation', input: { proposal: { category: 'security' } }, output: { accepted: true }, policy: 'validator-v1' },
];
describe('Retrace agent run traces', () => {
  it('creates a stable hash chain independent of recordedAt', () => {
    const a = createAgentRunTrace({ runId: 'run-1', provider: 'grokbot', model: 'grok', recordedAt: '2026-01-01T00:00:00Z', steps });
    const b = createAgentRunTrace({ runId: 'run-1', provider: 'grokbot', model: 'grok', recordedAt: '2030-01-01T00:00:00Z', steps });
    expect(a.rootHash).toBe(b.rootHash); expect(verifyAgentRunTrace(a).ok).toBe(true);
  });
  it('detects tampered step data', () => {
    const trace = structuredClone(createAgentRunTrace({ runId: 'run-1', provider: 'grokbot', model: 'grok', steps }));
    trace.steps[1].outputHash = 'f'.repeat(64);
    expect(verifyAgentRunTrace(trace)).toMatchObject({ ok: false, divergedAt: 1, reason: 'step hash mismatch' });
  });
  it('identifies provider-output divergence', () => {
    const original = createAgentRunTrace({ runId: 'run-1', provider: 'grokbot', model: 'grok', steps });
    const changed = steps.map((step, i) => i === 1 ? { ...step, output: { proposal: { category: 'bug' } } } : step);
    const candidate = createAgentRunTrace({ runId: 'run-2', provider: 'grokbot', model: 'grok', steps: changed });
    expect(compareAgentRunTraces(original, candidate)).toMatchObject({ ok: false, divergedAt: 1, reason: 'run step differs' });
  });
  it('rejects empty provider identity', () => {
    expect(() => createAgentRunTrace({ runId: 'run-1', provider: '', model: 'grok', steps: [] })).toThrow();
  });
});
