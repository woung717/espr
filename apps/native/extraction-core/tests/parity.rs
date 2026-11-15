use espr_extraction_core::{
    math::{self, Model, Sample},
    protocol,
};
use serde_json::Value;

#[test]
fn preserves_retained_typescript_features_and_schema_seven_learning() {
    // The TS reference features omit schema-6 slots 13 and 19. Prediction/learning expectations
    // were independently refreshed with NumPy for the unchanged RLS settings and 30 coordinates.
    let v: Value = serde_json::from_str(include_str!("parity.json")).unwrap();
    let samples: Vec<Sample> = serde_json::from_value(v["samples"].clone()).unwrap();
    let x = math::features(
        &samples,
        12000.0,
        24.0,
        2.2,
        18.0,
        &v["latency"],
        (&v["preinfusion"], &v["context"]),
    );
    assert_eq!(x.len(), v["features"].as_array().unwrap().len());
    for (actual, expected) in x.iter().zip(v["features"].as_array().unwrap()) {
        assert!((actual - expected.as_f64().unwrap()).abs() < 1e-10);
    }
    let m = Model::default();
    assert!((m.predict(&x) - v["prediction"].as_f64().unwrap()).abs() < 1e-10);
    let learned = m.learn(&x, 3.7);
    let expected: Model = serde_json::from_value(v["learned"].clone()).unwrap();
    for (a, b) in learned
        .coefficients
        .iter()
        .zip(expected.coefficients.iter())
    {
        assert!((a - b).abs() < 1e-10);
    }
    for (a, b) in learned
        .covariance
        .iter()
        .flatten()
        .zip(expected.covariance.iter().flatten())
    {
        assert!((a - b).abs() < 1e-10);
    }
    assert_eq!(learned.learned_shots, 1);
}
#[test]
fn command_vectors_match_existing_drivers() {
    assert_eq!(protocol::machine(0, &[]), [127, 0, 5, 132, 0]);
    assert_eq!(protocol::machine(2, &[2, 0]), [127, 0, 7, 138, 2, 2, 0]);
    let tare = protocol::scale(3, 13, &[0, 0]);
    assert_eq!(&tare[..8], &[165, 90, 3, 13, 0, 2, 0, 0]);
    assert_eq!(
        protocol::crc(&tare[..8]),
        u16::from_be_bytes([tare[8], tare[9]])
    );
}
#[test]
fn measurement_units_signed_values_and_dual_sensors() {
    assert_eq!(
        protocol::measurement(
            &[0xff, 0xff, 0xff, 0xf6, 0, 10, 0, 0, 0],
            false,
            "g",
            "total"
        ),
        Some((-1.0, Some(1.0), false))
    );
    let oz = protocol::measurement(&[0, 0, 0, 100, 0, 100, 0, 0, 1], false, "oz", "total").unwrap();
    assert!((oz.0 - 28.349523125).abs() < 1e-10);
    assert!(oz.2);
    assert_eq!(
        protocol::measurement(&[16, 100, 0, 0, 0, 40, 0, 0, 0], true, "g", "up"),
        Some((6.0, None, false))
    );
}
#[test]
fn resynchronizes_split_corrupt_and_fragmented_machine_frames() {
    fn reply(part: u8, data: &[u8]) -> Vec<u8> {
        let mut b = protocol::machine(0, data);
        b[0] = 126;
        b[1] |= part << 6;
        b[3] = 0;
        b[3] = b.iter().fold(0u8, |s, b| s.wrapping_add(*b));
        b
    }
    let mut decoder = protocol::Decoder::default();
    let mut bad = reply(0, &[99]);
    bad[3] ^= 1;
    assert!(decoder.push(&bad, true, 0.0).is_empty());
    let start = reply(1, &[1, 2]);
    assert!(decoder.push(&start[..3], true, 1.0).is_empty());
    assert!(decoder.push(&start[3..], true, 2.0).is_empty());
    assert!(decoder.push(&reply(2, &[3]), true, 3.0).is_empty());
    assert_eq!(
        decoder.push(&reply(3, &[4]), true, 4.0)[0].payload,
        [1, 2, 3, 4]
    );
}
