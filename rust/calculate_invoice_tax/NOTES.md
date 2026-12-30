# Notes: calculate_invoice_tax

Calculates US and Singapore invoice tax totals, net GST payable, compulsory registration requirements, and document classifications in integer minor units without external dependencies or file I/O.

## Design decisions

1. **Checked `i64` arithmetic instead of floating point**: Multiplications and sums use `checked_mul`, `checked_add`, and `checked_sub` so oversized amounts return `TaxError::ArithmeticOverflow` rather than silently rounding or wrapping.
2. **Half-up integer basis-point rounding**: For non-negative amounts and `900` bps GST, `(amount * rate_bps + 5_000) / 10_000` matches JavaScript `Math.round((amount * rate_bps) / 10000)` exactly with zero float drift.
3. **Pure in-memory rule constants**: The US and SG rule values from `packs/us/rules.json` and `packs/sg/rules.json` are encoded as typed `i64` constants so the crate performs no filesystem, network, clock, or random calls.

## Interviewer questions

1. Q: Why did you forbid unsafe code and panics in this crate?
   A: Billing and tax math should return explicit `TaxError` values on bad inputs or integer overflows instead of crashing a caller process. `#![forbid(unsafe_code)]` also guarantees memory safety at compile time.
2. Q: How do you prove parity with the TypeScript implementation?
   A: `scripts/native_fixtures.mjs` runs the original `calculateInvoiceTax` over 12 normal and adversarial cases and writes `fixtures/calculate_invoice_tax.json`. `tests/parity.rs` replays those exact inputs through Rust and asserts identical JSON fields or error refusal.
3. Q: What happens when a country pack changes in `packs/`?
   A: Because the Rust core avoids filesystem reads, the constants must be updated alongside the pack JSON and re-verified against regenerated parity fixtures in CI.
