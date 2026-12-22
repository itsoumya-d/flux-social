import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';

const modUrl = new URL('../lib/support-escalation.ts', import.meta.url);

async function loadModule() {
  const source = stripTypeScriptTypes(await readFile(modUrl, 'utf8'), { mode: 'strip', sourceUrl: modUrl.href });
  const ctx = createContext({ Math, Number, String, Error, Array, Object, Set, RegExp });
  const mod = new SourceTextModule(source, { context: ctx, identifier: modUrl.href });
  await mod.link(async (specifier) => {
    const imported = await import(specifier);
    return new SyntheticModule(
      Object.keys(imported),
      function () {
        for (const k of Object.keys(imported)) this.setExport(k, imported[k]);
      },
      { context: ctx },
    );
  });
  await mod.evaluate();
  return mod.namespace;
}

const mk = (overrides = {}) => ({
  id: 't-1',
  surface: 'supabase',
  summary: 'RLS policy denies project member read after invite',
  aiConfidence: 0.92,
  aiAttempts: 1,
  severity: 'sev3',
  repeatSignature: 'supabase rls invite 403',
  evidenceAttached: true,
  ...overrides,
});

test('normal case routes verified KB high-confidence ticket to auto_resolve', async () => {
  const { triageSupportTicket } = await loadModule();
  const res = triageSupportTicket(mk(), { knownKbSignatures: ['supabase rls invite 403'] });
  assert.equal(res.route, 'auto_resolve');
  assert.equal(res.repeatCount, 1);
  assert.deepEqual([...res.followUpActions], ['reply_with_verified_kb']);
  assert.equal(res.signatureDigest.length, 64);
});

test('empty input throws explicit SupportTriageError', async () => {
  const { triageSupportTicket, evaluateSupportTriageSuite } = await loadModule();
  assert.throws(() => triageSupportTicket(mk({ id: '   ' })), /ticket\.id/);
  assert.throws(() => triageSupportTicket(mk({ summary: '' })), /ticket\.summary/);
  assert.throws(() => triageSupportTicket(mk({ repeatSignature: '  ' })), /repeatSignature/);
  assert.throws(() => evaluateSupportTriageSuite([]), /non-empty/);
});

test('malformed input is rejected with clear errors', async () => {
  const { triageSupportTicket } = await loadModule();
  assert.throws(() => triageSupportTicket(mk({ surface: 'ftp' })), /unsupported surface/);
  assert.throws(() => triageSupportTicket(mk({ severity: 'p99' })), /unsupported severity/);
  assert.throws(() => triageSupportTicket(mk({ aiConfidence: 1.4 })), /\[0, 1\]/);
  assert.throws(() => triageSupportTicket(mk({ aiAttempts: -1 })), /non-negative/);
  assert.throws(
    () => triageSupportTicket(mk(), { recentSignatureCounts: { 'supabase rls invite 403': -2 } }),
    /non-negative/,
  );
});

test('boundary values for confidence, attempts, and repeat threshold', async () => {
  const { triageSupportTicket } = await loadModule();
  const atBound = triageSupportTicket(mk({ aiConfidence: 0.85, aiAttempts: 2 }), {
    knownKbSignatures: ['supabase rls invite 403'],
    recentSignatureCounts: { 'supabase rls invite 403': 1 },
  });
  assert.equal(atBound.route, 'auto_resolve');
  assert.equal(atBound.repeatCount, 2);

  const hitRepeat = triageSupportTicket(mk(), {
    knownKbSignatures: ['supabase rls invite 403'],
    recentSignatureCounts: { 'supabase rls invite 403': 2 },
  });
  assert.equal(hitRepeat.route, 'escalate_product_bug');
  assert.ok(hitRepeat.followUpActions.includes('file_product_fix'));
});

test('dependency diagnostics probe failure escalates safely and redacts secrets', async () => {
  const { triageSupportTicket } = await loadModule();
  const failed = triageSupportTicket(mk({ summary: 'Timeout token=abc123 sk_live_999999' }), {
    knownKbSignatures: ['supabase rls invite 403'],
    diagnosticsProbe: () => {
      throw new Error('probe timed out api_key=top-secret-xyz');
    },
  });
  assert.equal(failed.route, 'escalate_human_oncall');
  assert.ok(failed.reasons.includes('diagnostics_probe_failed'));
  assert.ok(!failed.safeSummary.includes('abc123'));
  assert.ok(!failed.safeSummary.includes('sk_live_999999'));
  assert.ok(!failed.diagnosticsError.includes('top-secret-xyz'));

  const badResp = triageSupportTicket(mk(), {
    diagnosticsProbe: () => ({ status: 'weird' }),
  });
  assert.equal(badResp.route, 'escalate_human_oncall');
  assert.equal(badResp.diagnosticsError, 'malformed diagnostics response');
});

test('invariant: digest deterministic and secrets never survive redaction', async () => {
  const { triageSupportTicket, redactSupportText } = await loadModule();
  const a = triageSupportTicket(mk({ repeatSignature: 'DNS  CNAME   Mismatch' }));
  const b = triageSupportTicket(mk({ repeatSignature: 'dns cname mismatch' }));
  assert.equal(a.signatureDigest, b.signatureDigest);
  const redacted = redactSupportText('key failed authorization=BearerXYZ password=hunter2');
  assert.ok(!redacted.includes('BearerXYZ'));
  assert.ok(!redacted.includes('hunter2'));
});

test('12-case eval suite beats naive confidence-only baseline', async () => {
  const { evaluateSupportTriageSuite } = await loadModule();
  const kb = { knownKbSignatures: ['supabase rls invite 403', 'dns cname pending', 'stripe webhook 400'] };
  const cases = [
    { ticket: mk({ id: 'c1', aiConfidence: 0.95 }), context: kb, expected: 'auto_resolve' },
    { ticket: mk({ id: 'c2', surface: 'dns', repeatSignature: 'dns cname pending', aiConfidence: 0.85 }), context: kb, expected: 'auto_resolve' },
    { ticket: mk({ id: 'c3', surface: 'stripe', repeatSignature: 'stripe webhook 400', aiAttempts: 2 }), context: kb, expected: 'auto_resolve' },
    { ticket: mk({ id: 'c4', aiConfidence: 0.6 }), context: kb, expected: 'kb_update_and_reply' },
    { ticket: mk({ id: 'c5', repeatSignature: 'new unknown bug', aiConfidence: 0.94 }), context: kb, expected: 'kb_update_and_reply' },
    { ticket: mk({ id: 'c6', aiAttempts: 3, aiConfidence: 0.94 }), context: kb, expected: 'kb_update_and_reply' },
    { ticket: mk({ id: 'c7', severity: 'sev1', aiConfidence: 0.99 }), context: kb, expected: 'escalate_human_oncall' },
    { ticket: mk({ id: 'c8', aiConfidence: 0.97 }), context: { ...kb, diagnosticsProbe: () => ({ healthy: false, errorCode: '502' }) }, expected: 'escalate_human_oncall' },
    { ticket: mk({ id: 'c9', aiConfidence: 0.92 }), context: { ...kb, diagnosticsProbe: () => { throw new Error('boom'); } }, expected: 'escalate_human_oncall' },
    { ticket: mk({ id: 'c10', aiConfidence: 0.96 }), context: { ...kb, recentSignatureCounts: { 'supabase rls invite 403': 2 } }, expected: 'escalate_product_bug' },
    { ticket: mk({ id: 'c11', surface: 'temporal', repeatSignature: 'workflow retry loop', aiConfidence: 0.91 }), context: { recentSignatureCounts: { 'workflow retry loop': 4 } }, expected: 'escalate_product_bug' },
    { ticket: mk({ id: 'c12', surface: 'cloudflare', repeatSignature: 'edge cache stale', aiConfidence: 0.88 }), context: {}, expected: 'kb_update_and_reply' },
  ];
  const summary = evaluateSupportTriageSuite(cases);
  assert.equal(summary.total, 12);
  assert.equal(summary.afterMatched, 12);
  assert.ok(summary.afterMatched > summary.beforeMatched);
  console.log(`support_triage_eval before=${summary.beforeMatched}/${summary.total} after=${summary.afterMatched}/${summary.total}`);
});
