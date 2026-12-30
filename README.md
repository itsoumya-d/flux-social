This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Post review dispatch regression tests

With Node.js 24, run the dependency-free action tests:

```bash
node --experimental-vm-modules --test tests/post-review-dispatch.test.mjs
```

These tests execute the complete production posts action module with Node's built-in TypeScript type stripping and isolated, inert mocks for every import. They do not install dependencies, load application SDKs, use credentials, or call a database or publishing service. They check that review-required posts are saved without immediate or scheduled publisher dispatch, while preserving non-review dispatch, saved fields, notifications and error behavior.

This is a fail-closed dispatch guard, not a complete approval workflow: review-required posts still use the existing `draft` status, the approval queue expects `pending_review`, and approval does not yet dispatch to the publisher. These tests do not verify UI, authentication integration, database policies or real provider delivery. The existing build/lint CI does not run this command automatically.

## Country Tax & Invoice Packs (`US` + `SG`)

`calculateInvoiceTax` (`lib/country-tax-pack.ts`) loads integer-cent tax and invoicing rules from `packs/<country>/rules.json` (rules as of `2026-12-17`) with an explicit `country` parameter (default: `US`; unknown countries throw `UnsupportedCountryError`).

| Country | Currency | Rule Pack | Coverage Summary |
|---|---|---|---|
| `US` (default) | `USD` | [`packs/us/rules.json`](./packs/us/rules.json) | Existing USD pricing baseline (`$0` / `$29` in cents) |
| `SG` | `SGD` | [`packs/sg/rules.json`](./packs/sg/rules.json) | IRAS 9% standard / 0% zero-rated GST, `S$1,000` simplified tax invoice ceiling, `S$1,000,000` registration threshold (`sources.lock.json`) |

```bash
node --experimental-vm-modules --test tests/country-pack-sg.test.mjs
```

Measured via `node --experimental-vm-modules --test tests/country-pack-sg.test.mjs`: `0/3` official IRAS worked examples supported before (`COUNTRY_PACK_NOT_FOUND`) -> **`3/3` IRAS worked examples exact to the cent (`6/6` tests passing)** after.

### Not covered yet
- Reverse charge, Overseas Vendor Registration (OVR), InvoiceNow transmission scheduling, and Customer Accounting for prescribed goods are not modeled yet.
- State/local US sales tax nexus rates vary by state and are left unmodeled (`default_tax_rate_bps: 0`).
- **Not legal or tax advice - check the official source.**

## Support Escalation & Repeat-Issue Triage (`lib/support-escalation.ts`)

`triageSupportTicket` and `evaluateSupportTriageSuite` route support tickets across `supabase`, `stripe`, `cloudflare`, `dns`, `temporal`, `auth`, and `billing` into `auto_resolve`, `kb_update_and_reply`, `escalate_human_oncall`, or `escalate_product_bug`, tracking repeat-signature thresholds, secret redaction, deterministic SHA-256 signature digests, and fail-safe `diagnosticsProbe` callbacks.

```bash
node --experimental-vm-modules --test tests/support-escalation.test.mjs
```

Measured via `node --experimental-vm-modules --test tests/support-escalation.test.mjs` across 12 fixed scenarios: confidence-only baseline **`4 / 12` (`0.3333`)** -> `triageSupportTicket` **`12 / 12` (`1.0000`)** (`7/7` tests passing).

### Limits
- Evaluates structured ticket objects and synchronous `diagnosticsProbe` callbacks offline without calling external ticketing, Grafana, Temporal, or LLM APIs during CI.

## Integration with `llm-control-plane`

[`llm-control-plane`](https://github.com/itsoumya-d/llm-control-plane) calls this repo's public `lib/support-escalation.ts` (`triageSupportTicket`) export via Node subprocess to validate ticket bounds, redact secrets, and chain SHA-256 audit receipts (`4/10` baseline -> `10/10` matched on fixed fixtures).
Run from `llm-control-plane`: `python3 integrations/flux-social/adapter.py --eval --flux-social-dir ../flux-social`


## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Native core (Rust)

`rust/calculate_invoice_tax` is the Rust version of `calculateInvoiceTax` in `lib/country-tax-pack.ts`. It calculates US and Singapore invoice tax totals, net GST payable, compulsory registration checks, and document classifications in integer minor units using checked `i64` arithmetic.

Why native: It runs without a Node runtime, enforces `#![forbid(unsafe_code)]`, and turns invalid inputs or integer overflows into typed `TaxError` values instead of rounding or crashing.

Run its tests: `cd rust && cargo test --all`

Parity: the Rust code and the original give the same answer on all 12 cases of `fixtures/calculate_invoice_tax.json`, which `scripts/native_fixtures.mjs` writes by running the original.
