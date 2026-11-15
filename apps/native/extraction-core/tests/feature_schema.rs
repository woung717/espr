use espr_extraction_core::math::{self, MODEL_VERSION, Model, N};
use serde_json::json;

const KEEP: [usize; N] = [
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 16, 17, 18, 20, 21, 22, 23, 24, 25, 26, 27,
    28, 29, 30, 31,
];

#[test]
fn projecting_a_legacy_model_preserves_predictions_and_subsequent_learning() {
    let legacy = Model {
        version: 6,
        coefficients: (0..32).map(|i| i as f64 / 100.0).collect(),
        covariance: (0..32)
            .map(|i| {
                (0..32)
                    .map(|j| if i == j { 0.5 } else { 0.0 } + 0.001 * (i + 1) as f64 * (j + 1) as f64)
                    .collect()
            })
            .collect(),
        learned_shots: 17,
    };
    let migrated = Model::load(&json!(legacy));
    assert_eq!(migrated.version, MODEL_VERSION);
    assert_eq!(migrated.learned_shots, 17);
    assert_eq!(migrated.coefficients.len(), N);
    for (i, &old_i) in KEEP.iter().enumerate() {
        assert_eq!(migrated.coefficients[i], legacy.coefficients[old_i]);
        for (j, &old_j) in KEEP.iter().enumerate() {
            assert_eq!(migrated.covariance[i][j], legacy.covariance[old_i][old_j]);
        }
    }
    let mut old_x: Vec<f64> = (0..32).map(|i| i as f64 / 32.0).collect();
    old_x[13] = 0.0;
    old_x[19] = 0.0;
    let x = math::project_features(6, &old_x).unwrap();
    assert!((legacy.predict(&old_x) - migrated.predict(&x)).abs() < 1e-12);
    // Compare a full 32-coordinate update to the migrated update, including cross-covariance.
    let px: Vec<f64> = legacy
        .covariance
        .iter()
        .map(|row| row.iter().zip(&old_x).map(|(a, b)| a * b).sum())
        .collect();
    let denominator = 1.0 + old_x.iter().zip(&px).map(|(a, b)| a * b).sum::<f64>();
    let error = 4.0
        - legacy
            .coefficients
            .iter()
            .zip(&old_x)
            .map(|(a, b)| a * b)
            .sum::<f64>();
    let learned = migrated.learn(&x, 4.0);
    for (i, &old_i) in KEEP.iter().enumerate() {
        let expected = legacy.coefficients[old_i] + px[old_i] / denominator * error;
        assert!((learned.coefficients[i] - expected).abs() < 1e-12);
    }
    assert_eq!(learned.learned_shots, 18);
}

#[test]
fn stop_response_timing_cannot_change_current_features() {
    let inputs = (json!({"enabled":false}), json!({"temperatureC":92}));
    let features = |latency| {
        math::features(
            &[],
            1000.0,
            2.0,
            1.0,
            18.0,
            &latency,
            (&inputs.0, &inputs.1),
        )
    };
    let without = features(json!({}));
    let with = features(json!({"machineStopRttMs":999}));
    assert_eq!(without.len(), N);
    assert_eq!(without, with);
}

#[test]
fn invalid_legacy_models_and_feature_schemas_do_not_silently_shift_coordinates() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!("parity.json")).unwrap();
    let mut invalid = fixture["learned"].clone();
    invalid["version"] = json!(6); // Thirty coordinates cannot be tagged as the old schema.
    assert_eq!(Model::load(&invalid).learned_shots, 0);
    assert!(math::project_features(6, &[0.0; N]).is_none());
    assert!(math::project_features(5, &[0.0; 32]).is_none());
    assert!(math::project_features(MODEL_VERSION, &[f64::NAN; N]).is_none());
    assert!(math::project_features(MODEL_VERSION, &[3.1; N]).is_none());
}
