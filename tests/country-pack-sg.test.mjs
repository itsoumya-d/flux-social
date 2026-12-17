import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm';

const modUrl = new URL('../lib/country-tax-pack.ts', import.meta.url);

async function loadModule() {
  const source = stripTypeScriptTypes(await readFile(modUrl, 'utf8'), { mode: 'strip', sourceUrl: modUrl.href });
  const ctx = createContext({ process, Math, Number, String, Error, Array, Object, JSON, URL, RegExp });
  const mod = new SourceTextModule(source, { context: ctx, identifier: modUrl.href });
  await mod.link(async (specifier) => {
    const imported = await import(specifier);
    return new SyntheticModule(
      Object.keys(imported),
      function () {
        for (const k of Object.keys(imported)) this.setExport(k, imported[k]);
      },
      { context: ctx }
    );
  });
  await mod.evaluate();
  return mod.namespace;
}

test('defaults to US pack and preserves existing USD pricing behavior', async () => {
  const { calculateInvoiceTax } = await loadModule();
  const res = calculateInvoiceTax({
    itemsCents: [2900],
    supplyType: 'standard',
    sellerGstRegistered: false,
    customerGstRegistered: false,
  });
  assert.equal(res.country, 'US');
  assert.equal(res.currency, 'USD');
  assert.equal(res.subtotalCents, 2900);
  assert.equal(res.taxCents, 0);
  assert.equal(res.totalCents, 2900);
  assert.equal(res.documentType, 'RECEIPT');
});

test('SG worked example 1: IRAS supply chain $300 + $18 input tax -> $27 output & $9 net GST', async () => {
  // source_url: https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/basics-of-gst/goods-and-services-tax-(gst)-what-it-is-and-how-it-works
  const { calculateInvoiceTax } = await loadModule();
  const res = calculateInvoiceTax({
    country: 'SG',
    itemsCents: [30000],
    inputTaxCents: 1800,
    supplyType: 'standard',
    sellerGstRegistered: true,
    customerGstRegistered: false,
  });
  assert.equal(res.currency, 'SGD');
  assert.equal(res.taxCents, 2700);
  assert.equal(res.totalCents, 32700);
  assert.equal(res.netGstPayableCents, 900);
  assert.equal(res.documentType, 'RECEIPT');
});

test('SG worked example 2: IRAS <= S$1,000 simplified tax invoice vs full tax invoice and zero-rated export', async () => {
  // source_url: https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/basics-of-gst/invoicing-price-display-and-record-keeping/invoicing-customers
  // source_url: https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/basics-of-gst/current-gst-rates
  const { calculateInvoiceTax } = await loadModule();
  const simplified = calculateInvoiceTax({
    country: 'SG',
    itemsCents: [90000],
    supplyType: 'standard',
    sellerGstRegistered: true,
    customerGstRegistered: true,
  });
  assert.equal(simplified.taxCents, 8100);
  assert.equal(simplified.totalCents, 98100);
  assert.equal(simplified.documentType, 'SIMPLIFIED_TAX_INVOICE');

  const fullInvoice = calculateInvoiceTax({
    country: 'SG',
    itemsCents: [100000],
    supplyType: 'standard',
    sellerGstRegistered: true,
    customerGstRegistered: true,
  });
  assert.equal(fullInvoice.totalCents, 109000);
  assert.equal(fullInvoice.documentType, 'TAX_INVOICE');

  const exportZeroRated = calculateInvoiceTax({
    country: 'SG',
    itemsCents: [50000],
    supplyType: 'zero_rated',
    sellerGstRegistered: true,
    customerGstRegistered: true,
  });
  assert.equal(exportZeroRated.taxCents, 0);
  assert.equal(exportZeroRated.documentType, 'COMMERCIAL_INVOICE');
});

test('SG worked example 3: IRAS S$1,000,000 GST registration threshold & non-registered GST block', async () => {
  // source_url: https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/basics-of-gst/goods-and-services-tax-(gst)-what-it-is-and-how-it-works
  const { calculateInvoiceTax } = await loadModule();
  assert.throws(
    () =>
      calculateInvoiceTax({
        country: 'SG',
        itemsCents: [10000],
        supplyType: 'standard',
        sellerGstRegistered: false,
        annualTaxableTurnoverCents: 100000001,
      }),
    /SG-IRAS-REG-1M/
  );
  const nonReg = calculateInvoiceTax({
    country: 'SG',
    itemsCents: [33000],
    supplyType: 'standard',
    sellerGstRegistered: false,
    annualTaxableTurnoverCents: 50000000,
  });
  assert.equal(nonReg.taxCents, 0);
  assert.equal(nonReg.gstRegistrationRequired, false);
});

test('rejects unknown country codes and invalid non-integer/negative cent inputs without guessing', async () => {
  const { calculateInvoiceTax, UnsupportedCountryError } = await loadModule();
  assert.throws(
    () => calculateInvoiceTax({ country: 'XX', itemsCents: [1000], supplyType: 'standard', sellerGstRegistered: true }),
    UnsupportedCountryError
  );
  assert.throws(
    () => calculateInvoiceTax({ country: 'SG', itemsCents: [12.34], supplyType: 'standard', sellerGstRegistered: true }),
    /integer/
  );
  assert.throws(
    () => calculateInvoiceTax({ country: 'SG', itemsCents: [], supplyType: 'standard', sellerGstRegistered: true }),
    /non-empty/
  );
});

test('conserves integer minor-unit ledger invariant across multi-item rounding methods', async () => {
  const { calculateInvoiceTax } = await loadModule();
  const r = calculateInvoiceTax({
    country: 'SG',
    itemsCents: [333, 333, 334],
    inputTaxCents: 20,
    supplyType: 'standard',
    roundingMethod: 'subtotal',
    sellerGstRegistered: true,
    customerGstRegistered: true,
  });
  assert.equal(r.subtotalCents, 1000);
  assert.equal(r.taxCents, 90);
  assert.equal(r.totalCents, r.subtotalCents + r.taxCents);
  assert.equal(r.netGstPayableCents, r.taxCents - 20);
  assert.equal(Number.isInteger(r.totalCents), true);
});
