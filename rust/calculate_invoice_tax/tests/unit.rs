use calculate_invoice_tax::*;

fn sg_input(items_cents: Vec<i64>) -> InvoiceTaxInput {
    InvoiceTaxInput {
        country: "SG".to_string(),
        items_cents,
        input_tax_cents: 0,
        supply_type: SupplyType::Standard,
        rounding_method: RoundingMethod::Subtotal,
        seller_gst_registered: true,
        customer_gst_registered: true,
        annual_taxable_turnover_cents: None,
    }
}

#[test]
fn normal_sg_simplified_tax_invoice_matches_nine_percent() {
    let res = calculate_invoice_tax(&sg_input(vec![10_000, 20_000])).expect("valid SG invoice");
    assert_eq!(res.subtotal_cents, 30_000);
    assert_eq!(res.tax_cents, 2_700);
    assert_eq!(res.total_cents, 32_700);
    assert_eq!(res.document_type, InvoiceDocumentType::SimplifiedTaxInvoice);
}

#[test]
fn empty_items_is_refused() {
    assert_eq!(
        calculate_invoice_tax(&sg_input(vec![])),
        Err(TaxError::EmptyItems)
    );
}

#[test]
fn negative_amount_and_input_tax_are_refused() {
    assert_eq!(
        calculate_invoice_tax(&sg_input(vec![-5])),
        Err(TaxError::NegativeItemAmount(-5))
    );
    let mut bad = sg_input(vec![100]);
    bad.input_tax_cents = -1;
    assert_eq!(
        calculate_invoice_tax(&bad),
        Err(TaxError::NegativeInputTax(-1))
    );
}

#[test]
fn invalid_country_and_unregistered_over_threshold_are_refused() {
    let mut bad = sg_input(vec![1_000]);
    bad.country = "XX".to_string();
    assert_eq!(
        calculate_invoice_tax(&bad),
        Err(TaxError::UnsupportedCountry("XX".to_string()))
    );
    let mut unreg = sg_input(vec![1_000]);
    unreg.seller_gst_registered = false;
    unreg.annual_taxable_turnover_cents = Some(100_000_001);
    assert_eq!(
        calculate_invoice_tax(&unreg),
        Err(TaxError::GstRegistrationRequired)
    );
}

#[test]
fn limit_simplified_invoice_ceiling_flips_document_type() {
    let at_limit = calculate_invoice_tax(&sg_input(vec![91_743])).expect("at ceiling");
    assert_eq!(at_limit.total_cents, 100_000);
    assert_eq!(
        at_limit.document_type,
        InvoiceDocumentType::SimplifiedTaxInvoice
    );

    let over_limit = calculate_invoice_tax(&sg_input(vec![91_744])).expect("over ceiling");
    assert_eq!(over_limit.total_cents, 100_001);
    assert_eq!(over_limit.document_type, InvoiceDocumentType::TaxInvoice);
}

#[test]
fn zero_amount_and_item_by_item_rounding_order() {
    let zero = calculate_invoice_tax(&sg_input(vec![0])).expect("zero valid");
    assert_eq!(zero.tax_cents, 0);
    assert_eq!(zero.total_cents, 0);

    let mut per_item = sg_input(vec![55, 55, 55]);
    per_item.rounding_method = RoundingMethod::ItemByItem;
    let res = calculate_invoice_tax(&per_item).expect("item rounding");
    assert_eq!(res.tax_cents, 15);
}

#[test]
fn overflow_returns_typed_error() {
    assert_eq!(
        calculate_invoice_tax(&sg_input(vec![i64::MAX, 1])),
        Err(TaxError::ArithmeticOverflow)
    );
    assert_eq!(
        calculate_invoice_tax(&sg_input(vec![i64::MAX / 2])),
        Err(TaxError::ArithmeticOverflow)
    );
}
