// Runs the original `calculateInvoiceTax` of this repo and writes fixtures/calculate_invoice_tax.json.
// The Rust core in rust/calculate_invoice_tax must give the same answer for every case.
import { mkdirSync, writeFileSync } from "node:fs";
import * as original from "../lib/country-tax-pack.ts";

const calculateInvoiceTax = original.calculateInvoiceTax ?? original.default?.calculateInvoiceTax;

// Each case: ["short_name", [first argument, second argument, ...]].
const CASES = [
  ["sg_standard_simplified", [{ country: "SG", itemsCents: [10000, 20000], supplyType: "standard", sellerGstRegistered: true, customerGstRegistered: true }]],
  ["sg_standard_tax_invoice", [{ country: "SG", itemsCents: [100000], supplyType: "standard", sellerGstRegistered: true, customerGstRegistered: true }]],
  ["sg_zero_rated_commercial", [{ country: "SG", itemsCents: [50000], supplyType: "zero_rated", sellerGstRegistered: true, customerGstRegistered: true }]],
  ["sg_item_by_item_rounding", [{ country: "SG", itemsCents: [55, 55, 55], supplyType: "standard", roundingMethod: "item_by_item", sellerGstRegistered: true, customerGstRegistered: false }]],
  ["sg_with_input_tax_credit", [{ country: "SG", itemsCents: [50000], inputTaxCents: 6000, supplyType: "standard", sellerGstRegistered: true, customerGstRegistered: true }]],
  ["us_default_receipt", [{ country: "US", itemsCents: [2900], supplyType: "standard", sellerGstRegistered: false }]],
  ["empty_items_refused", [{ country: "SG", itemsCents: [], supplyType: "standard", sellerGstRegistered: true }]],
  ["zero_amount_item", [{ country: "SG", itemsCents: [0], supplyType: "standard", sellerGstRegistered: true, customerGstRegistered: true }]],
  ["limit_simplified_ceiling", [{ country: "SG", itemsCents: [91743], supplyType: "standard", sellerGstRegistered: true, customerGstRegistered: true }]],
  ["negative_item_refused", [{ country: "SG", itemsCents: [-100], supplyType: "standard", sellerGstRegistered: true }]],
  ["invalid_country_refused", [{ country: "XX", itemsCents: [1000], supplyType: "standard", sellerGstRegistered: true }]],
  ["invalid_unregistered_over_threshold", [{ country: "SG", itemsCents: [1000], supplyType: "standard", sellerGstRegistered: false, annualTaxableTurnoverCents: 100000001 }]],
];

// Calls the original function with the arguments of one case.
function call(args) {
  return calculateInvoiceTax(...args);
}

const cases = CASES.map(([name, args]) => {
  const given = JSON.parse(JSON.stringify(args));
  try {
    return { name, args: given, expected: call(args) ?? null };
  } catch (error) {
    return { name, args: given, error: error.name };
  }
});
const data = { unit: "calculate_invoice_tax", source: "lib/country-tax-pack.ts:calculateInvoiceTax", cases };
mkdirSync(new URL("../fixtures/", import.meta.url), { recursive: true });
writeFileSync(new URL("../fixtures/calculate_invoice_tax.json", import.meta.url), JSON.stringify(data, null, 2) + "\n");
process.stdout.write(`${cases.length} cases written to fixtures/calculate_invoice_tax.json\n`);
