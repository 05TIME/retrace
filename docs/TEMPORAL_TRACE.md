# Temporal LLM reasoning traces in retrace

retrace originally recorded only the final triage decision. This extension adds a
second trace kind, `temporal-llm`, that records the temporal LLM's **intermediate
reasoning steps** and puts every one of them into the same deterministic SHA-256
hash chain. The full path from input to output can then be replayed and verified,
and the first intermediate step that changed can be pointed to.

The Python side lives in the time-llm project (`src/timellm_trace/`); its copy of
this document is `time-llm/docs/TEMPORAL_TRACE.md`.

## Trace format

```json
{
  "kind": "temporal-llm",
  "version": "retrace-temporal/1",
  "operation": "predict_future",
  "seed": 1337,
  "checkpointHash": "<sha256 of the checkpoint file, or null>",
  "weightsHash": "<sha256 of the model parameters and buffers>",
  "inputHash": "<sha256 of the canonical input step output>",
  "steps": [{ "index": 0, "name": "provenance", "input": null, "output": {...}, "prevHash": "000...0", "hash": "..." }],
  "rootHash": "<hash of the last step>"
}
```

The chain is exactly retrace's: `step.hash = sha256(prevHash + '|' + canonicalize({index, name, input, output}))`,
starting from the genesis hash `'0'.repeat(64)`, and `rootHash` is the last step's hash.
No wall-clock time is recorded or hashed. The model's time-step ids act as the clock.

Steps, in order (tiny 2-layer model):

| Step | Contents |
|---|---|
| `provenance` | trace/emitter versions, checkpoint sha256 and step, weights sha256, model config, seed, device, dtype, tokenizer, quantization settings |
| `input` | operation, timeline, input token ids, time_ids, tense ids, future time id, event spans |
| `temporal-embedding` | token embedding, the temporal vector read for the time/tense ids, residual after injection |
| `layer-N-attention` | recomputed attention map commitment, per head and query the top-k attended keys with weights and the row entropy, attention output |
| `layer-N-projection` | past / present / future TemporalProjection activations, their mean-square energy, projection input and output |
| `layer-N-output` | block input and output |
| `final-norm` | final norm output |
| `state-update` | DeterministicStateUpdate per-position states, final state (commitment and values), output |
| `logits` | logits commitment, argmax per position, top-k next tokens with log-probs at the last position |
| `causality` | `detect_causality` leave-one-event-out ranking and each event's influence contribution |
| `output` | output token ids and text, and the engine result with floats quantized |

Every tensor is stored as a commitment: `sha256` over a header
(`int32le|shape=...|scale=1e-4|`) plus the little-endian int32 bytes of the
quantized tensor in C order, with a small readable summary (shape, count, min,
max, mean, abs mean). Floats elsewhere are stored as integers scaled by 10^4.
Hashed payloads therefore contain only integers, strings, booleans, null, arrays
and objects, so Python and JavaScript produce identical canonical JSON.

## Emitting (Python, time-llm)

```bash
cd time-llm
PYTHONPATH=src .venv/bin/python -m timellm_trace emit --checkpoint runs/tiny_cpu \
  --timeline traces/timeline.json --operation predict_future --out traces/predict.json
PYTHONPATH=src .venv/bin/python -m timellm_trace emit --checkpoint runs/tiny_cpu \
  --timeline traces/timeline.json --operation manipulate_time --event river --alteration '{"shift": 2}' \
  --out traces/manipulate.json
PYTHONPATH=src .venv/bin/python -m timellm_trace replay --checkpoint runs/tiny_cpu \
  --trace traces/predict.json --timeline traces/timeline.json
```

Operations: `analyze_past`, `predict_future`, `detect_causality`, `manipulate_time`.
For `manipulate_time` the traced forward pass is the counterfactual timeline.
Without `--checkpoint` the engine uses `--config` (default `configs/timeoe_tiny.yaml`, a random tiny model).

## Verifying (TypeScript, retrace)

```bash
node scripts/verify-temporal-trace.mjs verify traces/predict.json
node scripts/verify-temporal-trace.mjs verify traces/predict.json rerun.json   # replay comparison
node scripts/verify-temporal-trace.mjs diff traces/predict.json traces/manipulate.json
```

Library functions in `src/core/temporalTrace.ts` (exported from `src/core`):

- `verifyTemporalTrace(trace)`: recomputes every step hash and returns `Verified`/`Mismatch`
  per step and for the root, plus `firstDiverged` (index, step name, reason).
- `replayTemporalTrace(recorded, rerun)`: compares a recorded trace with a re-run, step by step.
- `diffTemporalTraces(original, whatIf)`: what-if diff, matching steps by name and comparing
  their content independently of chain position; lists changed fields per step, output tokens
  and causality ranking before/after.

## Versioning

Triage traces keep `ENGINE_VERSION = 'retrace-core/2'`. Bumping it would make every stored
triage trace display as "legacy" and would fail the golden-hash test, so the temporal trace
kind carries its own version, `retrace-temporal/1`, and the verifier accepts only versions it knows.

## Limitations

- **Quantization tolerance.** Values are rounded to 1e-4. A change smaller than 5e-5 usually
  does not change the hash, and a value sitting within float noise of a rounding boundary
  (x.xxxx5) can flip its quantized integer. Hashes prove equality at 1e-4 resolution, not bit equality of floats.
- **CPU vs GPU.** Bit-identical replay was checked on CPU only. GPU kernels (and different
  batch shapes, thread counts or library versions) can change low bits; after 1e-4 quantization
  most such differences vanish, but not all are guaranteed to. Replay on the same device,
  dtype and torch version as the recording.
- **Attention maps are recomputed.** SDPA does not return its weights, so the emitter
  recomputes them in float32 from the captured attention input with the same projections,
  RoPE, mask and softmax. They describe the same computation but are not read out of the kernel.
- **Per-position states are recomputed** with the same DeterministicStateUpdate formulas;
  the last one was checked to equal the state the model returned.
- **Scope.** One full forward pass over the encoded timeline is traced (plus the engine's
  causality reruns summarized in the causality step). Token-by-token decoding steps that use
  the KV cache are represented by the output tokens, not by separate per-step internals.
- **Integrity, not authenticity.** The chain detects edits. Anyone who can rewrite a trace can
  recompute the whole chain, so signing the root hash would be needed to prove origin.
- The tiny checkpoint used for testing is barely trained; its outputs are not meaningful yet.
