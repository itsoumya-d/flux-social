import fs from 'node:fs';
import path from 'node:path';

export interface CountryRuleRecord {
  id: string;
  decides: string;
  values: Record<string, unknown>;
  source_url: string;
  checked_on: string;
}

export interface CountryTaxPack {
  country: string;
  currency: string;
  minor_unit_digits: number;
  rules: CountryRuleRecord[];
}

export type SupplyType = 'standard' | 'zero_rated' | 'exempt';
export type RoundingMethod = 'subtotal' | 'item_by_item';
export type InvoiceDocumentType = 'TAX_INVOICE' | 'SIMPLIFIED_TAX_INVOICE' | 'RECEIPT' | 'COMMERCIAL_INVOICE';

export interface InvoiceTaxInput {
  country?: string;
  itemsCents: number[];
  inputTaxCents?: number;
  supplyType: SupplyType;
  roundingMethod?: RoundingMethod;
  sellerGstRegistered: boolean;
  customerGstRegistered?: boolean;
  annualTaxableTurnoverCents?: number;
}

export interface InvoiceTaxBreakdown {
  country: string;
  currency: string;
  subtotalCents: number;
  taxRateBps: number;
  taxCents: number;
  totalCents: number;
  netGstPayableCents: number;
  gstRegistrationRequired: boolean;
  documentType: InvoiceDocumentType;
  appliedRuleIds: string[];
}

export class UnsupportedCountryError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'UnsupportedCountryError';
    this.code = code;
  }
}

export function loadCountryTaxPack(country = 'US', packsRoot?: string): CountryTaxPack {
  const code = String(country || '').trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(code)) {
    throw new UnsupportedCountryError('COUNTRY_PACK_NOT_FOUND', `Unsupported country code: ${country}`);
  }
  const baseDir = packsRoot || path.join(process.cwd(), 'packs');
  const rulePath = path.join(baseDir, code, 'rules.json');
  if (!fs.existsSync(rulePath)) {
    throw new UnsupportedCountryError('COUNTRY_PACK_NOT_FOUND', `Missing country pack for ${code.toUpperCase()}`);
  }
  return JSON.parse(fs.readFileSync(rulePath, 'utf8')) as CountryTaxPack;
}

function getRule(pack: CountryTaxPack, prefix: string): CountryRuleRecord {
  const found = pack.rules.find((r) => r.id.startsWith(prefix));
  if (!found) {
    throw new UnsupportedCountryError('RULE_MISSING', `Missing rule ${prefix} in ${pack.country}`);
  }
  return found;
}

export function calculateInvoiceTax(input: InvoiceTaxInput, packsRoot?: string): InvoiceTaxBreakdown {
  if (!Array.isArray(input.itemsCents) || input.itemsCents.length === 0) {
    throw new Error('itemsCents must be a non-empty integer array.');
  }
  for (const amt of input.itemsCents) {
    if (!Number.isInteger(amt) || amt < 0) {
      throw new Error(`Every item amount must be a non-negative integer minor unit: ${amt}`);
    }
  }
  const inputTaxCents = input.inputTaxCents ?? 0;
  if (!Number.isInteger(inputTaxCents) || inputTaxCents < 0) {
    throw new Error(`inputTaxCents must be a non-negative integer: ${inputTaxCents}`);
  }

  const pack = loadCountryTaxPack(input.country ?? 'US', packsRoot);
  const subtotalCents = input.itemsCents.reduce((sum, n) => sum + n, 0);

  if (pack.country === 'US') {
    return {
      country: 'US',
      currency: pack.currency,
      subtotalCents,
      taxRateBps: 0,
      taxCents: 0,
      totalCents: subtotalCents,
      netGstPayableCents: 0,
      gstRegistrationRequired: false,
      documentType: 'RECEIPT',
      appliedRuleIds: pack.rules.map((r) => r.id),
    };
  }

  const rateRule = getRule(pack, 'SG-IRAS-GST-900');
  const invRule = getRule(pack, 'SG-IRAS-INV-1000');
  const regRule = getRule(pack, 'SG-IRAS-REG-1M');
  const turnoverThreshold = Number(regRule.values.compulsory_turnover_threshold_cents);
  const gstRegistrationRequired =
    typeof input.annualTaxableTurnoverCents === 'number' && input.annualTaxableTurnoverCents > turnoverThreshold;

  if (gstRegistrationRequired && !input.sellerGstRegistered) {
    throw new Error('SG-IRAS-REG-1M: Seller exceeding S$1,000,000 taxable turnover must register for GST before invoicing.');
  }

  const taxRateBps =
    input.sellerGstRegistered && input.supplyType === 'standard' ? Number(rateRule.values.standard_rate_bps) : 0;
  const method = input.roundingMethod ?? 'subtotal';
  const taxCents =
    method === 'item_by_item'
      ? input.itemsCents.reduce((acc, item) => acc + Math.round((item * taxRateBps) / 10000), 0)
      : Math.round((subtotalCents * taxRateBps) / 10000);
  const totalCents = subtotalCents + taxCents;
  const simplifiedCeiling = Number(invRule.values.simplified_invoice_max_total_cents);

  let documentType: InvoiceDocumentType = 'RECEIPT';
  if (input.sellerGstRegistered && input.customerGstRegistered) {
    if (input.supplyType === 'standard') {
      documentType = totalCents <= simplifiedCeiling ? 'SIMPLIFIED_TAX_INVOICE' : 'TAX_INVOICE';
    } else {
      documentType = 'COMMERCIAL_INVOICE';
    }
  }

  return {
    country: pack.country,
    currency: pack.currency,
    subtotalCents,
    taxRateBps,
    taxCents,
    totalCents,
    netGstPayableCents: taxCents - inputTaxCents,
    gstRegistrationRequired,
    documentType,
    appliedRuleIds: [rateRule.id, invRule.id, regRule.id],
  };
}
