//! Parity: the crate must agree with the original `calculateInvoiceTax` on every case of `fixtures/calculate_invoice_tax.json`.
use serde_json::Value;

/// One case. `args` holds the arguments of the original function, in order.
/// An input that the crate refuses must give `Err`.
fn run_case(args: &[Value]) -> Result<Value, String> {
    let raw = args.first().ok_or("missing input object")?;
    let items = raw["itemsCents"]
        .as_array()
        .ok_or("itemsCents")?
        .iter()
        .map(|v| v.as_i64().ok_or("item integer"))
        .collect::<Result<Vec<_>, _>>()?;
    let supply_type = match raw["supplyType"].as_str().ok_or("supplyType")? {
        "standard" => calculate_invoice_tax::SupplyType::Standard,
        "zero_rated" => calculate_invoice_tax::SupplyType::ZeroRated,
        "exempt" => calculate_invoice_tax::SupplyType::Exempt,
        other => return Err(format!("invalid supplyType: {other}")),
    };
    let rounding_method = match raw
        .get("roundingMethod")
        .and_then(Value::as_str)
        .unwrap_or("subtotal")
    {
        "subtotal" => calculate_invoice_tax::RoundingMethod::Subtotal,
        "item_by_item" => calculate_invoice_tax::RoundingMethod::ItemByItem,
        other => return Err(format!("invalid roundingMethod: {other}")),
    };
    let input = calculate_invoice_tax::InvoiceTaxInput {
        country: raw
            .get("country")
            .and_then(Value::as_str)
            .unwrap_or("US")
            .to_string(),
        items_cents: items,
        input_tax_cents: raw
            .get("inputTaxCents")
            .and_then(Value::as_i64)
            .unwrap_or(0),
        supply_type,
        rounding_method,
        seller_gst_registered: raw["sellerGstRegistered"]
            .as_bool()
            .ok_or("sellerGstRegistered")?,
        customer_gst_registered: raw
            .get("customerGstRegistered")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        annual_taxable_turnover_cents: raw
            .get("annualTaxableTurnoverCents")
            .and_then(Value::as_i64),
    };
    let answer = calculate_invoice_tax::calculate_invoice_tax(&input).map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "country": answer.country,
        "currency": answer.currency,
        "subtotalCents": answer.subtotal_cents,
        "taxRateBps": answer.tax_rate_bps,
        "taxCents": answer.tax_cents,
        "totalCents": answer.total_cents,
        "netGstPayableCents": answer.net_gst_payable_cents,
        "gstRegistrationRequired": answer.gst_registration_required,
        "documentType": answer.document_type.as_str(),
        "appliedRuleIds": answer.applied_rule_ids,
    }))
}

fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) if x.is_f64() || y.is_f64() => {
            match (x.as_f64(), y.as_f64()) {
                (Some(x), Some(y)) => (x - y).abs() <= 1e-9 * x.abs().max(y.abs()).max(1.0),
                _ => false,
            }
        }
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(x, y))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}

#[test]
fn parity_with_the_original_on_every_case() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../fixtures/calculate_invoice_tax.json"
    );
    let text = std::fs::read_to_string(path).expect("the fixtures file");
    let data: Value = serde_json::from_str(&text).expect("valid JSON");
    let cases = data["cases"].as_array().expect("a list of cases");
    assert!(cases.len() >= 10, "only {} cases", cases.len());
    for case in cases {
        let args = case["args"].as_array().expect("a list of arguments");
        match (run_case(args), case.get("expected")) {
            (Ok(got), Some(want)) => {
                assert!(same(&got, want), "{}: got {got}, want {want}", case["name"])
            }
            (Err(_), None) => {}
            (got, want) => panic!("{}: got {got:?}, want {want:?}", case["name"]),
        }
    }
}
