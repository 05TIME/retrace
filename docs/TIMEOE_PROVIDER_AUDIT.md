# TIMEŒ provider audit traces using Retrace

Retrace's deterministic core can audit AI-provider workflows without pretending that a generative model is deterministic. This extension adds `src/core/agent-trace.ts`, a provider-neutral hash-chained run record.

## Intended TIMEŒ flow
1. Grokbot (or another model) returns a proposal.
2. TIMEŒ COMMAND validates the structured response and applies deterministic policy checks.
3. Retrace records ordered stages: prompt construction, provider response, TIMEŒ validation, authorization decision, and execution result.
4. Each stage stores SHA-256 digests of its input/output, its policy version, and a hash linked to the previous stage.
5. Retrace verifies the chain later and compares fresh runs to identify exactly which stage diverged.

## Determinism boundary
The hash chain, canonical input/output digests, policy versions, and replay verification are deterministic. LLM generation is probabilistic: a fresh call may produce a different response. A mismatch is evidence of divergence, not automatically a security failure. Replaying a stored trace verifies its integrity; it does not rerun or reproduce the provider's internal inference.

## Privacy and security
The trace stores digests rather than raw prompts or model responses. Keep raw payloads, credentials, and user data in the owning system with explicit access controls and retention. Never write API keys into traces or repository files. A recorded authorization decision is evidence only; execution still requires TIMEŒ COMMAND's own permission and approval gates.

## Example
```ts
import { createAgentRunTrace, verifyAgentRunTrace } from './agent-trace';
const trace = createAgentRunTrace({
  runId: 'cmd-123/task-4', provider: 'grokbot', model: 'configured-model-id',
  steps: [
    { name: 'provider-response', input: request, output: proposal, policy: 'schema-v1' },
    { name: 'timeoe-validation', input: proposal, output: validation, policy: 'timeoe-policy-v1' },
  ],
});
const verification = verifyAgentRunTrace(trace);
```

This module is a reusable audit primitive. It does not connect to a provider, perform network calls, store secrets, or authorize actions.
