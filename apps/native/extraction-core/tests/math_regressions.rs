use espr_extraction_core::math::{self, Model, Sample};
use serde_json::{Value, json};
fn sample(t: f64, w: f64, q: f64) -> Sample {
    Sample {
        elapsed_ms: t,
        weight_grams: w,
        control_flow: Some(q),
        reported_flow: Some(q),
        predicted_final_grams: None,
        latency: Value::Null,
        machine_context: Value::Null,
    }
}
fn features(samples: &[Sample], t: f64, w: f64, q: f64, dose: f64) -> Vec<f64> {
    math::features(
        samples,
        t,
        w,
        q,
        dose,
        &json!({}),
        (&Value::Null, &json!({})),
    )
}
#[test]
fn sustained_outflow_rejects_single_drop_gaps_and_weight_decreases() {
    assert!(math::onset(&[(0.0, 0.0), (100.0, 0.4), (500.0, 0.4), (1000.0, 0.4)]).is_none());
    assert!(
        math::onset(&[
            (0.0, 0.0),
            (100.0, 0.1),
            (2000.0, 0.2),
            (2100.0, 0.3),
            (2200.0, 0.4)
        ])
        .is_none()
    );
    assert!(
        math::onset(&[
            (0.0, 0.0),
            (100.0, 0.1),
            (200.0, 0.0),
            (400.0, 0.1),
            (500.0, 0.2)
        ])
        .is_none()
    );
    let points: Vec<_> = (0..5).map(|i| (i as f64 * 100.0, i as f64 * 0.2)).collect();
    assert!(math::onset(&points[..4]).is_none());
    assert_eq!(math::onset(&points), Some((0.0, 0.0)));
}
#[test]
fn preinfusion_wait_before_outflow_does_not_change_trajectory_features() {
    let pouring: Vec<_> = (0..31)
        .map(|i| sample(i as f64 * 100.0, i as f64 * 0.2, 2.0))
        .collect();
    let mut delayed: Vec<_> = (0..200)
        .map(|i| sample(i as f64 * 100.0, 0.0, 0.0))
        .collect();
    delayed.extend(
        pouring
            .iter()
            .map(|p| sample(p.elapsed_ms + 20000.0, p.weight_grams, 2.0)),
    );
    assert_eq!(
        features(&pouring[..30], 3000.0, 6.0, 2.0, 18.0),
        features(&delayed[..230], 23000.0, 6.0, 2.0, 18.0)
    );
    let mut points: Vec<_> = pouring[..8]
        .iter()
        .map(|p| (p.elapsed_ms, p.weight_grams))
        .collect();
    points.extend((0..30).map(|i| (800.0 + i as f64 * 100.0, 1.4)));
    assert_eq!(math::onset(&points), Some((0.0, 0.0)));
}
#[test]
fn dose_preinfusion_temperature_pressure_and_latency_are_distinct_features() {
    let base = features(&[], 10000.0, 20.0, 2.0, 18.0);
    let dose = features(&[], 10000.0, 20.0, 2.0, 20.0);
    assert_eq!(base[..10], dose[..10]);
    assert_ne!(base[10..12], dose[10..12]);
    let configured = math::features(
        &[],
        10000.0,
        20.0,
        2.0,
        18.0,
        &json!({"machineStartRttMs":100,"scaleQueryRttMs":50}),
        (
            &json!({"enabled":true,"timeSeconds":5,"waitSeconds":10}),
            &json!({"targetTemperatureC":93,"temperatureC":91,"pressureSetting":7,"temperatureAgeMs":100}),
        ),
    );
    assert_eq!(base[..12], configured[..12]);
    assert_eq!(&configured[12..19], &[0.1, 0.0, 0.05, 0.0, 0.0, 0.0, 1.0]);
    assert_eq!(&configured[19..23], &[1.0, 1.0, 0.5, 1.0]);
    assert_eq!(
        &configured[23..],
        &[0.93, 0.91, 0.7, 100.0 / 30000.0, 1.0, 1.0, 1.0]
    );
    assert_eq!(
        Model::default().predict(&base),
        Model::default().predict(&configured)
    );
}
#[test]
fn same_current_flow_and_yield_still_use_the_whole_trajectory() {
    let trace = |flows: &[f64]| -> Vec<Sample> {
        flows
            .iter()
            .enumerate()
            .map(|(i, q)| sample((i + 1) as f64 * 1000.0, (i + 1) as f64 * 2.0, *q))
            .collect()
    };
    let a = features(&trace(&[2.0; 6]), 7000.0, 14.0, 2.0, 18.0);
    let b = features(
        &trace(&[0.3, 0.6, 4.0, 4.0, 3.0, 2.0]),
        7000.0,
        14.0,
        2.0,
        18.0,
    );
    assert_eq!(a[1], b[1]);
    assert_eq!(a[6], b[6]);
    assert_ne!(a, b);
    let trained = Model::default().learn(&b, 6.0);
    assert_ne!(trained.predict(&a), trained.predict(&b));
}
#[test]
fn incompatible_or_corrupt_model_resets_to_rust_owned_prior() {
    let expected = Model::default();
    let mut value = json!(expected);
    value["version"] = json!(4);
    assert_eq!(json!(Model::load(&value)), json!(expected));
    value = json!(expected);
    value["coefficients"] = json!([1]);
    assert_eq!(json!(Model::load(&value)), json!(expected));
    value = json!(expected);
    value["covariance"][0][1] = json!(5);
    assert_eq!(json!(Model::load(&value)), json!(expected));
}
