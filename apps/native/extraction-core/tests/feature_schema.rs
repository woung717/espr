use espr_extraction_core::math::{self, FLOW_INDEX, MODEL_VERSION, Model, N, Sample};
use serde_json::json;

const SCHEMA7_KEEP: [usize; N] = [0, 1, 3, 5, 6, 10, 21, 22, 23, 25, 2, 9, 24];
const SCHEMA6_KEEP: [usize; 30] = [
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 16, 17, 18, 20, 21, 22, 23, 24, 25, 26, 27,
    28, 29, 30, 31,
];

fn sample(
    t: f64,
    weight_grams: f64,
    reported_flow: f64,
    control_flow: f64,
    canonical_flow: f64,
    temperature: f64,
) -> Sample {
    Sample {
        elapsed_ms: t,
        weight_grams,
        reported_flow: Some(reported_flow),
        control_flow: Some(control_flow),
        canonical_flow: Some(canonical_flow),
        predicted_final_grams: None,
        latency: json!({}),
        machine_context: json!({"temperatureC": temperature}),
    }
}

#[test]
fn schema_six_to_nine_models_reset_to_the_schema_ten_seed() {
    for version in [6, 7, 8, 9] {
        let legacy = Model {
            version,
            coefficients: (0..N).map(|i| i as f64 / 100.0).collect(),
            covariance: (0..N)
                .map(|i| (0..N).map(|j| if i == j { 0.5 } else { 0.0 }).collect())
                .collect(),
            learned_shots: 17,
        };
        assert_eq!(json!(Model::load(&json!(legacy))), json!(Model::default()));
    }
    assert_eq!(Model::default().version, MODEL_VERSION);
    assert_eq!(Model::default().coefficients.len(), N);
}

#[test]
fn schema_seven_and_six_features_project_onto_the_thirteen_schema_ten_coordinates() {
    let mut old7: Vec<f64> = (0..30).map(|i| i as f64 / 60.0).collect();
    old7[3] = 0.5;
    let projected = math::project_features(7, &old7).unwrap();
    assert_eq!(
        projected,
        SCHEMA7_KEEP.iter().map(|&i| old7[i]).collect::<Vec<_>>()
    );

    let mut old6 = vec![0.0; 32];
    for (i, &old_i) in SCHEMA6_KEEP.iter().enumerate() {
        old6[old_i] = old7[i];
    }
    old6[13] = 2.5;
    old6[19] = -2.5;
    assert_eq!(math::project_features(6, &old6), Some(projected.clone()));

    let samples = vec![
        sample(9000.0, 9.0, 4.0, 4.2, 3.0, 92.0),
        sample(9400.0, 9.4, 4.2, 4.4, 3.3, 92.0),
        sample(9800.0, 9.8, 4.4, 4.6, 3.6, 91.0),
    ];
    let replayed = math::project_features_at(7, &old7, &samples, 10000.0).unwrap();
    assert!((replayed[FLOW_INDEX] - 3.3 / 3.0).abs() < 1e-12);
    assert!((replayed[10] - 0.6 / 3.0).abs() < 1e-12);
    let mean = projected[2] * 3.0;
    assert!((replayed[11] - (3.6 / mean - 1.0)).abs() < 1e-12);
    assert_eq!(
        replayed
            .iter()
            .enumerate()
            .filter(|(i, _)| !matches!(*i, 1 | 10 | 11))
            .map(|(_, v)| *v)
            .collect::<Vec<_>>(),
        projected
            .iter()
            .enumerate()
            .filter(|(i, _)| !matches!(*i, 1 | 10 | 11))
            .map(|(_, v)| *v)
            .collect::<Vec<_>>()
    );
}

#[test]
fn schema_eight_features_gain_recomputed_canonical_flow_trend_ratio_and_temperature() {
    let old8 = vec![1.0, 1.1, 1.0, 0.4, 0.7, 1.0, 0.0, 0.0, 0.92, 0.7];
    let samples = vec![
        sample(8000.0, 8.0, 3.9, 3.5, 99.0, 91.0),
        sample(9000.0, 9.0, 4.0, 3.2, 3.0, 91.0),
        sample(9400.0, 9.4, 4.1, 3.4, 3.2, 92.0),
        sample(9800.0, 9.8, 4.2, 3.6, 3.4, 92.0),
    ];
    let projected = math::project_features_at(8, &old8, &samples, 10000.0).unwrap();
    assert_eq!(projected.len(), N);
    assert_eq!(projected[0], old8[0]);
    assert_eq!(&projected[2..10], &old8[2..]);
    assert!((projected[1] - 3.2 / 3.0).abs() < 1e-12);
    assert!((projected[10] - 0.4 / 3.0).abs() < 1e-12);
    assert!((projected[11] - 0.4 / 3.0).abs() < 1e-12);
    assert!((projected[12] - 0.92).abs() < 1e-12);
}

#[test]
fn current_features_have_thirteen_bounded_coordinates_and_missing_flow_is_zero() {
    let inputs = (
        json!({"enabled": true, "timeSeconds": 5, "waitSeconds": 2}),
        json!({"targetTemperatureC": 93, "temperatureC": 91, "pressureSetting": 7}),
    );
    let features = math::features(&[], 1000.0, 2.0, Some(1.0), 18.0, (&inputs.0, &inputs.1));
    assert_eq!(features.len(), N);
    assert_eq!(features[0], 1.0);
    assert_eq!(features[1], 0.0);
    assert_eq!(&features[5..], &[1.0, 0.5, 0.2, 0.93, 0.7, 0.0, 0.0, 0.91]);
    assert!(features.iter().all(|value| value.abs() <= 3.0));
    assert_eq!(
        features,
        math::features(&[], 1000.0, 2.0, Some(1.0), 18.0, (&inputs.0, &inputs.1))
    );
    let missing = math::features(&[], 1000.0, 2.0, None, 18.0, (&inputs.0, &inputs.1));
    assert_eq!(missing[1], 0.0);
    assert_eq!(missing[10], 0.0);
    assert_eq!(missing[11], 0.0);
}

#[test]
fn invalid_legacy_models_and_feature_schemas_do_not_silently_shift_coordinates() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!("parity.json")).unwrap();
    let mut invalid = fixture["learned"].clone();
    invalid["version"] = json!(9);
    assert_eq!(
        Model::load(&invalid).learned_shots,
        Model::default().learned_shots
    );
    assert!(math::project_features(6, &[0.0; N]).is_none());
    assert!(math::project_features(7, &[0.0; N]).is_none());
    assert!(math::project_features(8, &[0.0; N]).is_none());
    assert!(math::project_features(9, &[0.0; N - 1]).is_none());
    assert!(math::project_features(5, &[0.0; 32]).is_none());
    assert!(math::project_features(MODEL_VERSION, &[f64::NAN; N]).is_none());
    assert!(math::project_features(MODEL_VERSION, &[3.1; N]).is_none());
    assert!(math::project_features(7, &[3.1; 30]).is_none());
    assert!(math::project_features(6, &[0.0; 32]).is_some());
}
