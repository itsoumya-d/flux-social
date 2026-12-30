//! Integer-cent US and Singapore invoice tax calculator. The Rust version of `calculateInvoiceTax` in `lib/country-tax-pack.ts`.
#![forbid(unsafe_code)]

use std::fmt;

const SG_STANDARD_RATE_BPS: i64 = 900;
const SG_SIMPLIFIED_MAX_TOTAL_CENTS: i64 = 100_000;
const SG_COMPULSORY_TURNOVER_CENTS: i64 = 100_000_000;

/// Supply tax classification for an invoice.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SupplyType {
    /// Standard-rated taxable supply.
    Standard,
    /// Zero-rated export or qualifying supply.
    ZeroRated,
    /// Tax-exempt supply.
    Exempt,
}

/// Rounding strategy applied when computing GST from basis points.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RoundingMethod {
    /// Round once on the invoice subtotal.
    Subtotal,
    /// Round per line item and sum the tax.
    ItemByItem,
}

/// Output document classification for a calculated invoice.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InvoiceDocumentType {
    /// Full tax invoice above simplified ceiling.
    TaxInvoice,
    /// Simplified tax invoice at or below S$1,000 including GST.
    SimplifiedTaxInvoice,
    /// Standard receipt.
    Receipt,
    /// Commercial invoice for zero-rated or exempt supplies.
    CommercialInvoice,
}

impl InvoiceDocumentType {
    /// Returns the uppercase JSON label matching the TypeScript implementation.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::TaxInvoice => "TAX_INVOICE",
            Self::SimplifiedTaxInvoice => "SIMPLIFIED_TAX_INVOICE",
            Self::Receipt => "RECEIPT",
            Self::CommercialInvoice => "COMMERCIAL_INVOICE",
        }
    }
}

/// Input payload for integer-cent invoice tax calculation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InvoiceTaxInput {
    /// Two-letter ISO country code (`US` or `SG`).
    pub country: String,
    /// Non-empty slice of non-negative item amounts in minor units.
    pub items_cents: Vec<i64>,
    /// Non-negative input tax credits in minor units.
    pub input_tax_cents: i64,
    /// Supply tax classification.
    pub supply_type: SupplyType,
    /// Tax rounding strategy.
    pub rounding_method: RoundingMethod,
    /// Whether the seller is GST-registered.
    pub seller_gst_registered: bool,
    /// Whether the customer is GST-registered.
    pub customer_gst_registered: bool,
    /// Optional annual taxable turnover in minor units.
    pub annual_taxable_turnover_cents: Option<i64>,
}

/// Calculated invoice tax breakdown matching `InvoiceTaxBreakdown`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InvoiceTaxBreakdown {
    /// Resolved uppercase country code.
    pub country: String,
    /// Three-letter currency code.
    pub currency: String,
    /// Sum of item amounts before tax.
    pub subtotal_cents: i64,
    /// Effective tax rate in basis points.
    pub tax_rate_bps: i64,
    /// Computed tax amount in minor units.
    pub tax_cents: i64,
    /// Subtotal plus tax in minor units.
    pub total_cents: i64,
    /// Output tax minus input tax credit.
    pub net_gst_payable_cents: i64,
    /// True when seller turnover exceeds compulsory registration threshold.
    pub gst_registration_required: bool,
    /// Invoice document classification.
    pub document_type: InvoiceDocumentType,
    /// Ordered rule identifiers applied to the calculation.
    pub applied_rule_ids: Vec<&'static str>,
}

/// Errors returned when invoice tax inputs or rules cannot be satisfied safely.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TaxError {
    /// Item list was empty.
    EmptyItems,
    /// Item amount was negative.
    NegativeItemAmount(i64),
    /// Input tax credit was negative.
    NegativeInputTax(i64),
    /// Country code is unsupported or malformed.
    UnsupportedCountry(String),
    /// Seller exceeds compulsory registration threshold without registering.
    GstRegistrationRequired,
    /// Checked `i64` arithmetic overflowed.
    ArithmeticOverflow,
}

impl fmt::Display for TaxError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyItems => write!(f, "itemsCents must be a non-empty integer array."),
            Self::NegativeItemAmount(v) => {
                write!(f, "Every item amount must be a non-negative integer minor unit: {v}")
            }
            Self::NegativeInputTax(v) => {
                write!(f, "inputTaxCents must be a non-negative integer: {v}")
            }
            Self::UnsupportedCountry(c) => write!(f, "Unsupported country code: {c}"),
            Self::GstRegistrationRequired => write!(
                f,
                "SG-IRAS-REG-1M: Seller exceeding S$1,000,000 taxable turnover must register for GST before invoicing."
            ),
            Self::ArithmeticOverflow => write!(f, "checked i64 arithmetic overflow"),
        }
    }
}

impl std::error::Error for TaxError {}

fn round_bps(amount_cents: i64, rate_bps: i64) -> Result<i64, TaxError> {
    let prod = amount_cents
        .checked_mul(rate_bps)
        .ok_or(TaxError::ArithmeticOverflow)?;
    let bumped = prod
        .checked_add(5_000)
        .ok_or(TaxError::ArithmeticOverflow)?;
    Ok(bumped / 10_000)
}

/// Calculates invoice tax in minor units using checked integer arithmetic.
pub fn calculate_invoice_tax(input: &InvoiceTaxInput) -> Result<InvoiceTaxBreakdown, TaxError> {
    if input.items_cents.is_empty() {
        return Err(TaxError::EmptyItems);
    }
    let mut subtotal_cents: i64 = 0;
    for &amt in &input.items_cents {
        if amt < 0 {
            return Err(TaxError::NegativeItemAmount(amt));
        }
        subtotal_cents = subtotal_cents
            .checked_add(amt)
            .ok_or(TaxError::ArithmeticOverflow)?;
    }
    if input.input_tax_cents < 0 {
        return Err(TaxError::NegativeInputTax(input.input_tax_cents));
    }

    let code = input.country.trim().to_ascii_lowercase();
    if code.len() != 2 || !code.bytes().all(|b| b.is_ascii_lowercase()) {
        return Err(TaxError::UnsupportedCountry(input.country.clone()));
    }

    match code.as_str() {
        "us" => Ok(InvoiceTaxBreakdown {
            country: "US".to_string(),
            currency: "USD".to_string(),
            subtotal_cents,
            tax_rate_bps: 0,
            tax_cents: 0,
            total_cents: subtotal_cents,
            net_gst_payable_cents: 0,
            gst_registration_required: false,
            document_type: InvoiceDocumentType::Receipt,
            applied_rule_ids: vec!["US-DEFAULT-CURRENCY-USD", "US-INVOICE-DOCUMENT-DEFAULT"],
        }),
        "sg" => {
            let gst_registration_required = input
                .annual_taxable_turnover_cents
                .is_some_and(|t| t > SG_COMPULSORY_TURNOVER_CENTS);
            if gst_registration_required && !input.seller_gst_registered {
                return Err(TaxError::GstRegistrationRequired);
            }
            let tax_rate_bps =
                if input.seller_gst_registered && input.supply_type == SupplyType::Standard {
                    SG_STANDARD_RATE_BPS
                } else {
                    0
                };
            let tax_cents = match input.rounding_method {
                RoundingMethod::ItemByItem => {
                    let mut acc: i64 = 0;
                    for &item in &input.items_cents {
                        acc = acc
                            .checked_add(round_bps(item, tax_rate_bps)?)
                            .ok_or(TaxError::ArithmeticOverflow)?;
                    }
                    acc
                }
                RoundingMethod::Subtotal => round_bps(subtotal_cents, tax_rate_bps)?,
            };
            let total_cents = subtotal_cents
                .checked_add(tax_cents)
                .ok_or(TaxError::ArithmeticOverflow)?;
            let net_gst_payable_cents = tax_cents
                .checked_sub(input.input_tax_cents)
                .ok_or(TaxError::ArithmeticOverflow)?;
            let document_type = if input.seller_gst_registered && input.customer_gst_registered {
                if input.supply_type == SupplyType::Standard {
                    if total_cents <= SG_SIMPLIFIED_MAX_TOTAL_CENTS {
                        InvoiceDocumentType::SimplifiedTaxInvoice
                    } else {
                        InvoiceDocumentType::TaxInvoice
                    }
                } else {
                    InvoiceDocumentType::CommercialInvoice
                }
            } else {
                InvoiceDocumentType::Receipt
            };
            Ok(InvoiceTaxBreakdown {
                country: "SG".to_string(),
                currency: "SGD".to_string(),
                subtotal_cents,
                tax_rate_bps,
                tax_cents,
                total_cents,
                net_gst_payable_cents,
                gst_registration_required,
                document_type,
                applied_rule_ids: vec!["SG-IRAS-GST-900", "SG-IRAS-INV-1000", "SG-IRAS-REG-1M"],
            })
        }
        _ => Err(TaxError::UnsupportedCountry(input.country.clone())),
    }
}
