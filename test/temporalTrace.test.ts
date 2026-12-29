import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  ENGINE_VERSION,
  GENESIS,
  TEMPORAL_TRACE_VERSION,
  diffTemporalTraces,
  isTemporalTrace,
  replayTemporalTrace,
  temporalStepHash,
  traceStatus,
  verifyTemporalTrace,
  type TemporalTrace,
} from '../src/core';

const load = (f: string): TemporalTrace =>
  JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8'));
const predict = () => load('temporal-predict.json');
const manipulate = () => load('temporal-manipulate.json');
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

describe('temporal-llm trace verification', () => {
  it('accepts a trace produced by the Python emitter, every step and the root Verified', () => {
    const t = predict();
    const r = verifyTemporalTrace(t);
    expect(r.ok).toBe(true);
    expect(r.root).toBe('Verified');
    expect(r.firstDiverged).toBeNull();
    expect(r.steps).toHaveLength(t.steps.length);
    expect(r.steps.every((s) => s.status === 'Verified')).toBe(true);
    expect(t.steps[0].prevHash).toBe(GENESIS);
    expect(t.rootHash).toBe(t.steps[t.steps.length - 1].hash);
    expect(isTemporalTrace(t)).toBe(true);
  });

  it('uses the same step hash rule as triage traces', () => {
    const t = predict();
    const s = t.steps[3];
    expect(temporalStepHash(s.prevHash, s.index, s.name, s.input, s.output)).toBe(s.hash);
  });

  it('records the reasoning path: time ids, projections, attention, state, causality, output', () => {
    const names = predict().steps.map((s) => s.name);
    for (const n of ['provenance', 'input', 'temporal-embedding', 'layer-0-attention', 'layer-0-projection',
      'layer-1-attention', 'layer-1-projection', 'state-update', 'logits', 'causality', 'output']) {
      expect(names).toContain(n);
    }
    const input = predict().steps.find((s) => s.name === 'input')!.output as Record<string, unknown>;
    expect(input.timeIds).toBeDefined();
    expect(input.tenseIds).toBeDefined();
  });

  it('reports the first intermediate step that was tampered with', () => {
    const t = clone(predict());
    const i = t.steps.findIndex((s) => s.name === 'layer-1-projection');
    const out = t.steps[i].output as { future: { summary: { max: number } } };
    out.future.summary.max += 1;
    const r = verifyTemporalTrace(t);
    expect(r.ok).toBe(false);
    expect(r.firstDiverged?.index).toBe(i);
    expect(r.firstDiverged?.name).toBe('layer-1-projection');
    expect(r.steps.slice(0, i).every((s) => s.status === 'Verified')).toBe(true);
    expect(r.steps[i].status).toBe('Mismatch');
  });

  it('detects a tampered state-update and a tampered causality ranking', () => {
    for (const name of ['state-update', 'causality', 'layer-0-attention']) {
      const t = clone(predict());
      const s = t.steps.find((x) => x.name === name)!;
      (s.output as Record<string, unknown>).injected = 1;
      const r = verifyTemporalTrace(t);
      expect(r.ok).toBe(false);
      expect(r.firstDiverged?.name).toBe(name);
    }
  });

  it('detects a re-hashed tamper at the next link', () => {
    const t = clone(predict());
    const i = t.steps.findIndex((s) => s.name === 'layer-0-projection');
    const s = t.steps[i];
    (s.output as Record<string, unknown>).extra = 'x';
    s.hash = temporalStepHash(s.prevHash, s.index, s.name, s.input, s.output);
    const r = verifyTemporalTrace(t);
    expect(r.ok).toBe(false);
    expect(r.firstDiverged?.index).toBe(i + 1);
    expect(r.firstDiverged?.reason).toBe('prevHash mismatch');
  });

  it('detects a changed root hash', () => {
    const t = clone(predict());
    t.rootHash = 'f'.repeat(64);
    const r = verifyTemporalTrace(t);
    expect(r.ok).toBe(false);
    expect(r.root).toBe('Mismatch');
    expect(r.firstDiverged).toBeNull();
  });

  it('rejects floats in hashed payloads, unknown versions and other kinds', () => {
    const t = clone(predict());
    (t.steps[2].output as Record<string, unknown>).leak = 0.25;
    expect(verifyTemporalTrace(t).firstDiverged?.reason).toMatch(/non-integer/);
    const v = clone(predict());
    v.version = 'retrace-temporal/99';
    expect(verifyTemporalTrace(v).ok).toBe(false);
    expect(verifyTemporalTrace({ kind: 'triage' }).ok).toBe(false);
    expect(verifyTemporalTrace('not json{').ok).toBe(false);
  });

  it('accepts the JSON text form', () => {
    const text = readFileSync(new URL('./fixtures/temporal-predict.json', import.meta.url), 'utf8');
    expect(verifyTemporalTrace(text).ok).toBe(true);
  });
});

describe('temporal-llm replay and what-if', () => {
  it('replay of an identical re-run is Verified with the same root', () => {
    const r = replayTemporalTrace(predict(), predict());
    expect(r.ok).toBe(true);
    expect(r.rootMatch).toBe(true);
  });

  it('replay reports the first step that differs on re-run', () => {
    const rerun = clone(predict());
    const i = rerun.steps.findIndex((s) => s.name === 'logits');
    rerun.steps[i].hash = 'a'.repeat(64);
    const r = replayTemporalTrace(predict(), rerun);
    expect(r.ok).toBe(false);
    expect(r.firstDiverged).toBe(i);
  });

  it('what-if diff: predict_future vs manipulate_time counterfactual', () => {
    const d = diffTemporalTraces(predict(), manipulate());
    expect(d.originalVerified).toBe(true);
    expect(d.whatIfVerified).toBe(true);
    expect(d.sameProvenance).toBe(true);
    expect(d.sameInput).toBe(false);
    expect(d.rootChanged).toBe(true);
    expect(d.firstChangedStep).toBe('input');
    expect(d.steps.find((s) => s.name === 'provenance')?.status).toBe('same');
    expect(d.steps.find((s) => s.name === 'layer-0-projection')?.status).toBe('changed');
  });

  it('what-if diff of a trace with itself shows no change', () => {
    const d = diffTemporalTraces(predict(), predict());
    expect(d.rootChanged).toBe(false);
    expect(d.firstChangedStep).toBeNull();
    expect(d.steps.every((s) => s.status === 'same')).toBe(true);
  });
});

describe('existing triage traces are unaffected', () => {
  it('keeps the triage engine version, so stored triage traces stay current', () => {
    expect(ENGINE_VERSION).toBe('retrace-core/2');
    expect(TEMPORAL_TRACE_VERSION).toBe('retrace-temporal/1');
    expect(traceStatus({ rootHash: 'x', seed: 1, steps: [], decision: { priority: 'Low', labels: [], assignee: null }, version: 'retrace-core/2' })).toBe('current');
  });
});
