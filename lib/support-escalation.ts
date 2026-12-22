import crypto from 'node:crypto';

export type SupportSurface =
  | 'supabase'
  | 'stripe'
  | 'cloudflare'
  | 'dns'
  | 'temporal'
  | 'auth'
  | 'billing'
  | 'other';

export type TicketSeverity = 'sev1' | 'sev2' | 'sev3';

export type TriageRoute =
  | 'auto_resolve'
  | 'kb_update_and_reply'
  | 'escalate_human_oncall'
  | 'escalate_product_bug';

export type FollowUpAction =
  | 'reply_with_verified_kb'
  | 'draft_kb_article'
  | 'file_product_fix'
  | 'update_ai_eval_fixture'
  | 'page_oncall';

export interface SupportTicket {
  id: string;
  surface: SupportSurface;
  summary: string;
  aiConfidence: number;
  aiAttempts: number;
  severity: TicketSeverity;
  repeatSignature: string;
  evidenceAttached: boolean;
  userErrorText?: string;
}

export interface DiagnosticsSnapshot {
  healthy: boolean;
  errorCode?: string;
}

export interface EscalationPolicy {
  minAutoResolveConfidence: number;
  maxAiAttempts: number;
  repeatBugThreshold: number;
}

export interface EscalationContext {
  knownKbSignatures?: string[];
  recentSignatureCounts?: Record<string, number>;
  policy?: Partial<EscalationPolicy>;
  diagnosticsProbe?: (ticket: SupportTicket) => DiagnosticsSnapshot;
}

export interface TriageDecision {
  ticketId: string;
  route: TriageRoute;
  repeatCount: number;
  safeSummary: string;
  signatureDigest: string;
  reasons: string[];
  followUpActions: FollowUpAction[];
  diagnosticsError?: string;
}

export interface TriageEvalSummary {
  total: number;
  beforeMatched: number;
  afterMatched: number;
  beforeAccuracy: number;
  afterAccuracy: number;
}

export class SupportTriageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SupportTriageError';
  }
}

export const DEFAULT_ESCALATION_POLICY: EscalationPolicy = {
  minAutoResolveConfidence: 0.85,
  maxAiAttempts: 2,
  repeatBugThreshold: 3,
};

const VALID_SURFACES = new Set<SupportSurface>([
  'supabase',
  'stripe',
  'cloudflare',
  'dns',
  'temporal',
  'auth',
  'billing',
  'other',
]);
const VALID_SEVERITIES = new Set<TicketSeverity>(['sev1', 'sev2', 'sev3']);
const SECRET_PATTERN =
  /(?:sk_(?:live|test)_[a-zA-Z0-9]+|eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+|(?:api_?key|token|secret|password|authorization)\s*[=:]\s*[^\s,;]+)/gi;

export function redactSupportText(input: string): string {
  return input.replace(SECRET_PATTERN, '[REDACTED]');
}

function normalizeSignature(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

function validateTicket(ticket: SupportTicket): void {
  if (!ticket || typeof ticket !== 'object') {
    throw new SupportTriageError('ticket must be an object');
  }
  if (!ticket.id || !ticket.id.trim()) {
    throw new SupportTriageError('ticket.id must be non-empty');
  }
  if (!ticket.summary || !ticket.summary.trim()) {
    throw new SupportTriageError('ticket.summary must be non-empty');
  }
  if (!VALID_SURFACES.has(ticket.surface)) {
    throw new SupportTriageError(`unsupported surface: ${ticket.surface}`);
  }
  if (!VALID_SEVERITIES.has(ticket.severity)) {
    throw new SupportTriageError(`unsupported severity: ${ticket.severity}`);
  }
  if (!Number.isFinite(ticket.aiConfidence) || ticket.aiConfidence < 0 || ticket.aiConfidence > 1) {
    throw new SupportTriageError('ticket.aiConfidence must be within [0, 1]');
  }
  if (!Number.isInteger(ticket.aiAttempts) || ticket.aiAttempts < 0) {
    throw new SupportTriageError('ticket.aiAttempts must be a non-negative integer');
  }
  if (!ticket.repeatSignature || !ticket.repeatSignature.trim()) {
    throw new SupportTriageError('ticket.repeatSignature must be non-empty');
  }
}

export function triageSupportTicket(
  ticket: SupportTicket,
  context: EscalationContext = {},
): TriageDecision {
  validateTicket(ticket);
  const policy: EscalationPolicy = {
    minAutoResolveConfidence:
      context.policy?.minAutoResolveConfidence ?? DEFAULT_ESCALATION_POLICY.minAutoResolveConfidence,
    maxAiAttempts: context.policy?.maxAiAttempts ?? DEFAULT_ESCALATION_POLICY.maxAiAttempts,
    repeatBugThreshold:
      context.policy?.repeatBugThreshold ?? DEFAULT_ESCALATION_POLICY.repeatBugThreshold,
  };
  if (policy.minAutoResolveConfidence < 0 || policy.minAutoResolveConfidence > 1) {
    throw new SupportTriageError('policy.minAutoResolveConfidence must be within [0, 1]');
  }
  if (!Number.isInteger(policy.maxAiAttempts) || policy.maxAiAttempts < 1) {
    throw new SupportTriageError('policy.maxAiAttempts must be >= 1');
  }
  if (!Number.isInteger(policy.repeatBugThreshold) || policy.repeatBugThreshold < 2) {
    throw new SupportTriageError('policy.repeatBugThreshold must be >= 2');
  }

  const sig = normalizeSignature(ticket.repeatSignature);
  const knownKb = new Set((context.knownKbSignatures ?? []).map(normalizeSignature));
  const priorCount = context.recentSignatureCounts?.[sig] ?? 0;
  if (!Number.isInteger(priorCount) || priorCount < 0) {
    throw new SupportTriageError('recentSignatureCounts value must be a non-negative integer');
  }
  const repeatCount = priorCount + 1;
  const reasons: string[] = [];
  const actions: FollowUpAction[] = [];
  let diagnosticsError: string | undefined;
  let probeUnhealthy = false;

  if (context.diagnosticsProbe) {
    try {
      const snap = context.diagnosticsProbe(ticket);
      if (!snap || typeof snap.healthy !== 'boolean') {
        diagnosticsError = 'malformed diagnostics response';
        reasons.push('diagnostics_probe_failed');
      } else if (!snap.healthy) {
        probeUnhealthy = true;
        reasons.push(`diagnostics_unhealthy:${snap.errorCode ?? 'unknown'}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      diagnosticsError = redactSupportText(msg);
      reasons.push('diagnostics_probe_failed');
    }
  }

  const safeSummary = redactSupportText(ticket.summary.trim());
  const digest = crypto.createHash('sha256').update(`${ticket.surface}:${sig}`).digest('hex');

  let route: TriageRoute;
  if (ticket.severity === 'sev1' || probeUnhealthy || diagnosticsError) {
    route = 'escalate_human_oncall';
    if (ticket.severity === 'sev1') reasons.push('sev1_requires_human');
    actions.push('page_oncall', 'update_ai_eval_fixture');
  } else if (repeatCount >= policy.repeatBugThreshold) {
    route = 'escalate_product_bug';
    reasons.push(`repeat_threshold:${repeatCount}>=${policy.repeatBugThreshold}`);
    actions.push('file_product_fix', 'draft_kb_article', 'update_ai_eval_fixture');
  } else if (
    knownKb.has(sig) &&
    ticket.aiConfidence >= policy.minAutoResolveConfidence &&
    ticket.aiAttempts <= policy.maxAiAttempts
  ) {
    route = 'auto_resolve';
    reasons.push('verified_kb_high_confidence');
    actions.push('reply_with_verified_kb');
  } else {
    route = 'kb_update_and_reply';
    if (!knownKb.has(sig)) reasons.push('missing_kb_entry');
    if (ticket.aiConfidence < policy.minAutoResolveConfidence) reasons.push('low_ai_confidence');
    if (ticket.aiAttempts > policy.maxAiAttempts) reasons.push('ai_attempts_exceeded');
    actions.push('draft_kb_article', 'update_ai_eval_fixture');
  }

  return {
    ticketId: ticket.id,
    route,
    repeatCount,
    safeSummary,
    signatureDigest: digest,
    reasons,
    followUpActions: actions,
    ...(diagnosticsError ? { diagnosticsError } : {}),
  };
}

export function evaluateSupportTriageSuite(
  cases: Array<{ ticket: SupportTicket; context?: EscalationContext; expected: TriageRoute }>,
): TriageEvalSummary {
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new SupportTriageError('cases must be non-empty');
  }
  let beforeMatched = 0;
  let afterMatched = 0;
  for (const item of cases) {
    const naiveRoute: TriageRoute =
      item.ticket.aiConfidence >= DEFAULT_ESCALATION_POLICY.minAutoResolveConfidence
        ? 'auto_resolve'
        : 'kb_update_and_reply';
    if (naiveRoute === item.expected) beforeMatched += 1;
    if (triageSupportTicket(item.ticket, item.context).route === item.expected) afterMatched += 1;
  }
  const total = cases.length;
  return {
    total,
    beforeMatched,
    afterMatched,
    beforeAccuracy: Number((beforeMatched / total).toFixed(4)),
    afterAccuracy: Number((afterMatched / total).toFixed(4)),
  };
}
