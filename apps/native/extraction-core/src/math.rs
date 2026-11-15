use serde::{Deserialize, Serialize};
use serde_json::Value;
pub const N: usize = 30;
pub const MODEL_VERSION: u32 = 7;
const LEGACY_N: usize = 32;
// Schema 6 slots 13 and 19 describe the stop response, which is unavailable at the decision.
const RETAINED_FEATURES: [usize; N] = [
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 16, 17, 18, 20, 21, 22, 23, 24, 25, 26, 27,
    28, 29, 30, 31,
];

/// Project frozen historical decision features without recomputing them from later observations.
pub fn project_features(version: u32, features: &[f64]) -> Option<Vec<f64>> {
    let size = match version {
        MODEL_VERSION => N,
        6 => LEGACY_N,
        _ => return None,
    };
    if features.len() != size || features.iter().any(|v| !v.is_finite() || v.abs() > 3.0) {
        return None;
    }
    Some(if version == 6 {
        RETAINED_FEATURES.iter().map(|&i| features[i]).collect()
    } else {
        features.to_vec()
    })
}
/// Observation-noise regularization in the RLS gain. Lower than the migration value: ten shots
/// cannot support the previous conservative gain.
const REGULARIZATION: f64 = 1.0;
const FORGETTING: f64 = 0.99;
/// A first-shot residual can legitimately exceed the old ±5 g bound. Keep a safety bound, but do
/// not truncate the learning signal at the observed residual scale.
const INNOVATION_LIMIT_GRAMS: f64 = 8.0;
const RESIDUAL_LIMIT_GRAMS: f64 = 15.0;
/// Prior flow coefficient after `q / 3` normalization: 2.5 s of residual flow. The migration
/// prior of 4.8 represented 1.6 s and consistently underpredicted the observed post-stop tail.
const PRIOR_FLOW_COEFFICIENT: f64 = 7.5;
const PRIOR_FLOW_VARIANCE: f64 = 2.0;
const PRIOR_DEFAULT_VARIANCE: f64 = 0.2;
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub version: u32,
    pub coefficients: Vec<f64>,
    pub covariance: Vec<Vec<f64>>,
    pub learned_shots: u64,
}
impl Default for Model {
    fn default() -> Self {
        Self {
            version: MODEL_VERSION,
            coefficients: (0..N)
                .map(|i| if i == 1 { PRIOR_FLOW_COEFFICIENT } else { 0.0 })
                .collect(),
            covariance: (0..N)
                .map(|i| {
                    (0..N)
                        .map(|j| {
                            if i == j {
                                if i == 1 {
                                    PRIOR_FLOW_VARIANCE
                                } else {
                                    PRIOR_DEFAULT_VARIANCE
                                }
                            } else {
                                0.0
                            }
                        })
                        .collect()
                })
                .collect(),
            learned_shots: 0,
        }
    }
}
impl Model {
    pub fn load(value: &Value) -> Self {
        let Ok(mut m) = serde_json::from_value::<Self>(value.clone()) else {
            return Self::default();
        };
        let size = match m.version {
            MODEL_VERSION => N,
            6 => LEGACY_N,
            _ => return Self::default(),
        };
        if m.coefficients.len() != size
            || m.covariance.len() != size
            || m.coefficients
                .iter()
                .any(|x| !x.is_finite() || x.abs() > 100.0)
            || m.covariance.iter().enumerate().any(|(i, row)| {
                row.len() != size
                    || row.iter().any(|x| !x.is_finite())
                    || row.get(i).copied().unwrap_or(0.0) <= 0.0
            })
        {
            return Self::default();
        }
        for i in 0..size {
            for j in 0..size {
                if (m.covariance[i][j] - m.covariance[j][i]).abs() > 1e-5 {
                    return Self::default();
                }
            }
        }
        if m.version == 6 {
            m.coefficients = RETAINED_FEATURES
                .iter()
                .map(|&i| m.coefficients[i])
                .collect();
            m.covariance = RETAINED_FEATURES
                .iter()
                .map(|&i| {
                    RETAINED_FEATURES
                        .iter()
                        .map(|&j| m.covariance[i][j])
                        .collect()
                })
                .collect();
            m.version = MODEL_VERSION;
        }
        m
    }
    pub fn predict(&self, x: &[f64]) -> f64 {
        self.coefficients
            .iter()
            .zip(x)
            .map(|(a, b)| a * b)
            .sum::<f64>()
            .clamp(0.0, RESIDUAL_LIMIT_GRAMS)
    }
    pub fn learn(&self, x: &[f64], y: f64) -> Self {
        let x = ndarray::ArrayView1::from(x);
        let p = ndarray::Array2::from_shape_fn((N, N), |(i, j)| self.covariance[i][j]);
        let beta = ndarray::ArrayView1::from(&self.coefficients);
        let px = p.dot(&x);
        let gain = &px / (REGULARIZATION + x.dot(&px));
        let error = (y - beta.dot(&x)).clamp(-INNOVATION_LIMIT_GRAMS, INNOVATION_LIMIT_GRAMS);
        let covariance = (&p
            - &gain.view().insert_axis(ndarray::Axis(1))
                * &px.view().insert_axis(ndarray::Axis(0)))
            / FORGETTING;
        let scale = covariance
            .diag()
            .iter()
            .map(|v| v / 10.0)
            .fold(1.0, f64::max);
        let coefficients = beta.to_owned() + gain * error;
        Self {
            version: MODEL_VERSION,
            coefficients: coefficients.to_vec(),
            covariance: (0..N)
                .map(|i| (0..N).map(|j| covariance[(i, j)] / scale).collect())
                .collect(),
            learned_shots: self.learned_shots + 1,
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    pub elapsed_ms: f64,
    pub weight_grams: f64,
    pub reported_flow: Option<f64>,
    pub control_flow: Option<f64>,
    pub predicted_final_grams: Option<f64>,
    #[serde(default)]
    pub latency: Value,
    #[serde(default)]
    pub machine_context: Value,
}
pub fn num(v: &Value, key: &str) -> f64 {
    v[key].as_f64().unwrap_or(0.0)
}
pub fn onset(points: &[(f64, f64)]) -> Option<(f64, f64)> {
    let mut window: Vec<(f64, f64)> = vec![];
    for &(t, w) in points {
        if let Some(&(pt, pw)) = window.last()
            && (t <= pt || t - pt > 1500.0 || w < pw - 0.05)
        {
            window.clear()
        }
        window.push((t, w));
        window.retain(|p| t - p.0 <= 3500.0);
        let mut start = None;
        let mut rises = 0;
        for pair in window.windows(2) {
            if pair[1].1 - pair[0].1 >= 0.05 {
                start.get_or_insert(pair[0]);
                rises += 1
            }
        }
        if let Some((st, sw)) = start
            && rises >= 3
            && t - st >= 400.0
            && w - sw >= 0.3
        {
            return Some((st, sw));
        }
    }
    None
}
pub fn flow(samples: &[Sample], t: f64, w: f64) -> Option<f64> {
    let mut points: Vec<(f64, f64)> = samples
        .iter()
        .filter(|p| t - p.elapsed_ms <= 800.0)
        .map(|p| (p.elapsed_ms, p.weight_grams))
        .collect();
    points.push((t, w));
    if points.len() < 4 || t - points[0].0 < 300.0 {
        return None;
    }
    let (mut sw, mut st, mut sy, mut stt, mut sty) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for (i, (time, y)) in points.iter().enumerate() {
        let v = (i + 1) as f64;
        let x = (time - t) / 1000.0;
        sw += v;
        st += v * x;
        sy += v * y;
        stt += v * x * x;
        sty += v * x * y;
    }
    let d = sw * stt - st * st;
    if d > 1e-8 {
        Some((sw * sty - st * sy) / d)
    } else {
        None
    }
}
pub fn features(
    samples: &[Sample],
    t: f64,
    w: f64,
    q: f64,
    dose: f64,
    lat: &Value,
    settings: (&Value, &Value),
) -> Vec<f64> {
    let (pre, ctx) = settings;
    let mut points: Vec<_> = samples
        .iter()
        .map(|s| (s.elapsed_ms, s.weight_grams))
        .collect();
    points.push((t, w));
    let start = onset(&points);
    let duration = start.map(|s| (t - s.0).max(0.0)).unwrap_or(0.0);
    let mean = start
        .map(|s| (w - s.1).max(0.0) / (duration / 1000.0).max(1.0))
        .unwrap_or(0.0);
    let flows: Vec<_> = samples
        .iter()
        .filter(|s| start.is_some_and(|st| s.elapsed_ms >= st.0) && s.control_flow.is_some())
        .collect();
    let variance = if flows.is_empty() {
        0.0
    } else {
        flows
            .iter()
            .map(|s| (s.control_flow.unwrap() - mean).powi(2))
            .sum::<f64>()
            / flows.len() as f64
    };
    let early: Vec<_> = flows
        .iter()
        .filter(|s| s.elapsed_ms - start.unwrap().0 <= 5000.0)
        .collect();
    let early_mean = if early.is_empty() {
        mean
    } else {
        early.iter().map(|s| s.control_flow.unwrap()).sum::<f64>() / early.len() as f64
    };
    let old = samples.iter().rev().find(|s| {
        start.is_some_and(|st| s.elapsed_ms >= st.0)
            && t - s.elapsed_ms >= 1000.0
            && s.control_flow.is_some()
    });
    let trend = old
        .map(|s| (q - s.control_flow.unwrap()) / ((t - s.elapsed_ms) / 1000.0))
        .unwrap_or(0.0);
    let c = |v: f64| v.clamp(-3.0, 3.0);
    let known = |v: &Value, k: &str| if v[k].is_number() { 1.0 } else { 0.0 };
    vec![
        1.0,
        c(q / 3.0),
        c(trend / 3.0),
        c(mean / 3.0),
        c(variance.sqrt() / 3.0),
        c(duration / 30000.0),
        c(w / 40.0),
        if start.is_some() { 1.0 } else { 0.0 },
        c(early_mean / 3.0),
        c(if mean > 0.1 { q / mean - 1.0 } else { 0.0 }),
        c(dose / 18.0),
        c(w / dose / 2.0),
        c(num(lat, "machineStartRttMs") / 1000.0),
        c(num(lat, "machineStatusRttMs") / 1000.0),
        c(num(lat, "scaleQueryRttMs") / 1000.0),
        c(num(lat, "scaleIntervalMs") / 1000.0),
        c(num(lat, "scaleJitterMs") / 1000.0),
        c(num(lat, "observedAgeMs") / 1000.0),
        known(lat, "scaleQueryRttMs"),
        if pre.is_object() { 1.0 } else { 0.0 },
        if pre["enabled"].as_bool() == Some(true) {
            1.0
        } else {
            0.0
        },
        c(num(pre, "timeSeconds") / 10.0),
        c(num(pre, "waitSeconds") / 10.0),
        c(num(ctx, "targetTemperatureC") / 100.0),
        c(num(ctx, "temperatureC") / 100.0),
        c(num(ctx, "pressureSetting") / 10.0),
        c(num(ctx, "temperatureAgeMs") / 30000.0),
        known(ctx, "targetTemperatureC"),
        known(ctx, "temperatureC"),
        known(ctx, "pressureSetting"),
    ]
}
