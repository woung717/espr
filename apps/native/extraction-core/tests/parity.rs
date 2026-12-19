use espr_extraction_core::{
    math::{self, Model, Sample},
    protocol,
};
use serde_json::Value;

#[test]
fn preserves_schema_ten_features_and_learning() {
    // Feature values and the RLS update were independently computed with NumPy for the thirteen
    // schema-10 coordinates, the replayed schema-10 seed and 0.1 observation-noise regularization.
    let v: Value = serde_json::from_str(include_str!("parity.json")).unwrap();
    let samples: Vec<Sample> = serde_json::from_value(v["samples"].clone()).unwrap();
    let x = math::features(
        &samples,
        12000.0,
        24.0,
        Some(2.0),
        18.0,
        (&v["preinfusion"], &v["context"]),
    );
    assert_eq!(x.len(), v["features"].as_array().unwrap().len());
    for (index, (actual, expected)) in x.iter().zip(v["features"].as_array().unwrap()).enumerate() {
        let expected = expected.as_f64().unwrap();
        assert!(
            (actual - expected).abs() < 1e-10,
            "feature {index}: {actual} != {expected}"
        );
    }
    let m = Model::default();
    assert!((m.predict(&x) - v["prediction"].as_f64().unwrap()).abs() < 1e-10);
    let learned = m.learn(&x, 10.2);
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
    assert_eq!(learned.learned_shots, expected.learned_shots);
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

#[test]
fn bookoo_and_felicita_command_vectors_match_drivers() {
    assert_eq!(
        protocol::bookoo_command(0x01, 0, 0),
        [0x03, 0x0a, 0x01, 0, 0, 0x08]
    );
    assert_eq!(
        protocol::bookoo_command(0x0a, 0, 0),
        [0x03, 0x0a, 0x0a, 0, 0, 0x03]
    );
    assert_eq!(protocol::felicita_command(0x54), [0x54]);
}
fn bookoo_frame(payload: [u8; 17]) -> Vec<u8> {
    let mut frame = vec![0x03, 0x0b];
    frame.extend_from_slice(&payload);
    frame.push(protocol::bookoo_xor(&frame));
    frame
}
#[test]
fn bookoo_measurement_parses_signed_weight_flow_and_rejects_out_of_spec_frames() {
    let mut payload = [0u8; 17];
    payload[3] = 1;
    payload[4] = 0x2d;
    payload[5..8].copy_from_slice(&[0, 0x04, 0xd2]);
    payload[8] = 0x2b;
    payload[9..11].copy_from_slice(&[0x00, 0xfa]);
    payload[11] = 85;
    let frame = bookoo_frame(payload);
    assert_eq!(
        protocol::bookoo_measurement(&frame),
        Some((-12.34, Some(2.5)))
    );
    let mut bad = frame.clone();
    bad[19] ^= 1;
    assert_eq!(protocol::bookoo_measurement(&bad), None);
    payload[11] = 101;
    assert_eq!(protocol::bookoo_measurement(&bookoo_frame(payload)), None);
    payload[11] = 80;
    payload[4] = b'?';
    assert_eq!(protocol::bookoo_measurement(&bookoo_frame(payload)), None);
}
#[test]
fn felicita_measurement_parses_grams_ounces_signs_and_rejects_invalid_frames() {
    let sample = [
        1, 2, 43, 48, 48, 48, 48, 48, 48, 32, 103, 83, 79, 48, 34, 137, 13, 10,
    ];
    assert_eq!(protocol::felicita_measurement(&sample), Some((0.0, None)));
    let mut grams = sample;
    grams[3..9].copy_from_slice(b"101010");
    assert_eq!(protocol::felicita_measurement(&grams), Some((1010.1, None)));
    let mut negative = grams;
    negative[2] = 0x2d;
    assert_eq!(
        protocol::felicita_measurement(&negative),
        Some((-1010.1, None))
    );
    let mut ounces = sample;
    ounces[3..9].copy_from_slice(b"020140");
    ounces[9..11].copy_from_slice(b"oz");
    let (weight, flow) = protocol::felicita_measurement(&ounces).unwrap();
    assert!((weight - 20.14 * 28.349523125).abs() < 1e-9);
    assert_eq!(flow, None);
    let mut invalid = sample;
    invalid[3] = b'x';
    assert_eq!(protocol::felicita_measurement(&invalid), None);
    invalid = sample;
    invalid[9..11].copy_from_slice(b"kg");
    assert_eq!(protocol::felicita_measurement(&invalid), None);
}
#[test]
fn bookoo_and_felicita_decoders_handle_split_and_corrupt_notifications() {
    let mut bookoo = protocol::BookooDecoder::default();
    let mut payload = [0u8; 17];
    payload[4] = 0x2b;
    payload[8] = 0x2b;
    let frame = bookoo_frame(payload);
    assert!(bookoo.push(&[0x99, 0x03, 0x0a]).is_empty());
    let frames = bookoo.push(&frame);
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0], frame);
    let felicita = [
        1, 2, 43, 48, 48, 48, 48, 48, 48, 32, 103, 83, 79, 48, 34, 137, 13, 10,
    ];
    let mut decoder = protocol::FelicitaDecoder::default();
    assert!(decoder.push(&[0xaa, 0x01]).is_empty());
    assert!(decoder.push(&felicita[..8]).is_empty());
    assert_eq!(decoder.push(&felicita[8..]), vec![felicita.to_vec()]);
}
