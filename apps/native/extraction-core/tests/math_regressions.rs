use espr_extraction_core::math::{self, Model, Sample};
use serde_json::{Value, json};
fn sample(t: f64, w: f64, q: f64) -> Sample {
    Sample {
        elapsed_ms: t,
        weight_grams: w,
        control_flow: Some(q),
        reported_flow: Some(q),
        canonical_flow: Some(q),
        predicted_final_grams: None,
        latency: Value::Null,
        machine_context: Value::Null,
    }
}
fn features(samples: &[Sample], t: f64, w: f64, q: f64, dose: f64) -> Vec<f64> {
    math::features(samples, t, w, Some(q), dose, (&Value::Null, &json!({})))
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
fn dose_preinfusion_temperature_and_pressure_are_distinct_features() {
    let base = features(&[], 10000.0, 20.0, 2.0, 18.0);
    let dose = features(&[], 10000.0, 20.0, 2.0, 20.0);
    assert_eq!(base[..5], dose[..5]);
    assert_ne!(base[5], dose[5]);
    let configured = math::features(
        &[],
        10000.0,
        20.0,
        Some(2.0),
        18.0,
        (
            &json!({"enabled":true,"timeSeconds":5,"waitSeconds":10}),
            &json!({"targetTemperatureC":93,"temperatureC":91,"pressureSetting":7,"temperatureAgeMs":100}),
        ),
    );
    assert_eq!(base[..6], configured[..6]);
    assert_eq!(&configured[6..], &[0.5, 1.0, 0.93, 0.7, 0.0, 0.0, 0.91]);
    assert_ne!(
        Model::default().predict(&base),
        Model::default().predict(&configured)
    );
}
#[test]
fn restored_canonical_flow_trend_changes_with_history() {
    let trace = |flows: &[f64]| -> Vec<Sample> {
        flows
            .iter()
            .enumerate()
            .map(|(i, q)| sample((i + 1) as f64 * 1000.0, (i + 1) as f64 * 2.0, *q))
            .collect()
    };
    let a = features(&trace(&[2.0; 6]), 7000.0, 14.0, 2.0, 18.0);
    let b = features(
        &trace(&[0.3, 0.6, 4.0, 4.0, 3.0, 4.0]),
        7000.0,
        14.0,
        2.0,
        18.0,
    );
    assert_eq!(a[1], b[1]);
    assert_eq!(a[4], b[4]);
    assert_ne!(a[10], b[10]);
    assert_ne!(a, b);
}
#[test]
fn canonical_flow_trend_uses_a_sample_at_least_one_second_old() {
    let samples = vec![
        sample(0.0, 0.0, 2.0),
        sample(1000.0, 2.0, 2.0),
        sample(2000.0, 4.0, 4.0),
    ];
    assert!((math::canonical_flow_trend(&samples, 3000.0, 6.0).unwrap() - 2.0).abs() < 1e-12);
}

#[test]
fn reported_flow_mean_uses_one_second_and_falls_back_when_too_sparse() {
    let samples = vec![
        sample(9100.0, 9.1, 3.0),
        sample(9500.0, 9.5, 3.3),
        sample(9800.0, 9.8, 3.6),
    ];
    assert!((math::reported_flow_mean(&samples, 10000.0, None).unwrap() - 3.3).abs() < 1e-12);
    assert!(math::reported_flow_mean(&samples, 12000.0, None).is_none());
    assert!(math::reported_flow_mean(&[], 10000.0, Some(2.5)).is_none());
    let zeros = vec![
        sample(0.0, 0.0, 0.0),
        sample(200.0, 0.0, 0.0),
        sample(400.0, 0.0, 0.0),
    ];
    assert!(math::reported_flow_mean(&zeros, 600.0, Some(0.0)).is_none());
    let samples = vec![
        sample(0.0, 0.0, 2.0),
        sample(100.0, 0.2, 2.2),
        sample(200.0, 0.4, 2.4),
    ];
    assert!((math::reported_flow_mean(&samples, 600.0, Some(2.6)).unwrap() - 2.3).abs() < 1e-12);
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
