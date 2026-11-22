use serde::{Deserialize, Serialize};
use serde_json::Value;
/// Schema 9 keeps the coordinates that have a plausible independent effect and restores three
/// interpretable trajectory terms: control-flow trend, control-flow/mean ratio and measured
/// temperature. Measurement latency, availability flags and near-constant diagnostics stay in the
/// raw records but are not model inputs.
pub const N: usize = 13;
pub const MODEL_VERSION: u32 = 9;
pub const FLOW_INDEX: usize = 1;
const SCHEMA8_N: usize = 10;
const SCHEMA7_N: usize = 30;
const SCHEMA6_N: usize = 32;
// Schema 7 slots 13 and 19 described the stop response, which is unavailable at the decision.
const SCHEMA6_RETAINED: [usize; SCHEMA7_N] = [
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 16, 17, 18, 20, 21, 22, 23, 24, 25, 26, 27,
    28, 29, 30, 31,
];
// Schema 7 coordinates retained by schema 9: intercept, recent flow, mean flow, outflow duration,
// yield, dose, pre-infusion time/wait, target temperature, pressure setting, control-flow trend,
// control-flow/mean ratio and measured temperature.
const SCHEMA7_RETAINED: [usize; N] = [0, 1, 3, 5, 6, 10, 21, 22, 23, 25, 2, 9, 24];

/// Project frozen historical decision features onto schema 9 without recomputing them from later
/// observations. Schema 8 lacks the three restored coordinates; [`project_features_at`] fills them
/// from the accepted samples when replaying a full record.
pub fn project_features(version: u32, features: &[f64]) -> Option<Vec<f64>> {
    let size = match version {
        MODEL_VERSION => N,
        8 => SCHEMA8_N,
        7 => SCHEMA7_N,
        6 => SCHEMA6_N,
        _ => return None,
    };
    if features.len() != size || features.iter().any(|v| !v.is_finite() || v.abs() > 3.0) {
        return None;
    }
    Some(match version {
        MODEL_VERSION => features.to_vec(),
        8 => {
            let mut projected = vec![0.0; N];
            projected[..SCHEMA8_N].copy_from_slice(features);
            projected
        }
        6 => {
            let schema7: Vec<f64> = SCHEMA6_RETAINED.iter().map(|&i| features[i]).collect();
            SCHEMA7_RETAINED.iter().map(|&i| schema7[i]).collect()
        }
        _ => SCHEMA7_RETAINED.iter().map(|&i| features[i]).collect(),
    })
}

/// Trend of control flow over at least one second. The stored schema-7 trend used the same
/// definition; schema-8 records recover it here.
pub fn control_flow_trend(samples: &[Sample], t: f64, current: f64) -> Option<f64> {
    let old = samples
        .iter()
        .rev()
        .find(|sample| t - sample.elapsed_ms >= 1000.0 && sample.control_flow.is_some())?;
    let seconds = (t - old.elapsed_ms) / 1000.0;
    (seconds > 0.0).then_some((current - old.control_flow?) / seconds)
}

fn current_control_flow(samples: &[Sample], t: f64) -> Option<f64> {
    samples
        .iter()
        .rev()
        .find(|sample| sample.elapsed_ms <= t && sample.control_flow.is_some())
        .and_then(|sample| sample.control_flow)
}

fn sample_temperature(samples: &[Sample], t: f64) -> Option<f64> {
    samples
        .iter()
        .rev()
        .filter(|sample| sample.elapsed_ms <= t)
        .find_map(|sample| sample.machine_context["temperatureC"].as_f64())
}

/// Project frozen features for a replayed record. Schema 7 and 6 records did not store the
/// one-second reported-flow mean, and schema 8 records omitted the restored trajectory terms, so
/// both are recomputed from accepted samples at the decision time.
pub fn project_features_at(
    version: u32,
    features: &[f64],
    samples: &[Sample],
    t: f64,
) -> Option<Vec<f64>> {
    let mut projected = project_features(version, features)?;
    if version == MODEL_VERSION {
        return Some(projected);
    }
    let control = if version == 8 {
        current_control_flow(samples, t)
    } else {
        features.get(1).map(|value| value * 3.0)
    };
    if let Some(flow) = reported_flow_mean(samples, t, None) {
        projected[FLOW_INDEX] = (flow / 3.0).clamp(-3.0, 3.0);
    }
    if version == 8 {
        if let Some(control) = control {
            if let Some(trend) = control_flow_trend(samples, t, control) {
                projected[10] = (trend / 3.0).clamp(-3.0, 3.0);
            }
            let mean = projected[2] * 3.0;
            if mean > 0.1 {
                projected[11] = (control / mean - 1.0).clamp(-3.0, 3.0);
            }
        }
        if let Some(temperature) = sample_temperature(samples, t) {
            projected[12] = (temperature / 100.0).clamp(-3.0, 3.0);
        }
    }
    Some(projected)
}

/// Mean scale-reported flow over the one second before the decision. A few slow-reporting scales
/// cannot supply this input; the caller then falls back to the regression control flow.
pub fn reported_flow_mean(samples: &[Sample], t: f64, current: Option<f64>) -> Option<f64> {
    let mut sum = 0.0;
    let mut count = 0usize;
    let mut earliest = t;
    for sample in samples {
        if sample.elapsed_ms > t || t - sample.elapsed_ms > 1000.0 {
            continue;
        }
        if let Some(value) = sample
            .reported_flow
            .filter(|value| value.is_finite() && *value >= 0.0)
        {
            sum += value;
            count += 1;
            earliest = earliest.min(sample.elapsed_ms);
        }
    }
    if let Some(value) = current.filter(|value| value.is_finite() && *value >= 0.0) {
        sum += value;
        count += 1;
        earliest = earliest.min(t);
    }
    (count >= 3 && t - earliest >= 500.0 && sum > 0.0).then_some(sum / count as f64)
}

/// Observation-noise regularization in the RLS gain. The release-six validation favoured the
/// 0.03–0.1 range; 0.1 keeps the faster adaptation without making a five-shot model brittle.
const REGULARIZATION: f64 = 0.1;
const FORGETTING: f64 = 0.99;
/// A first-shot residual can legitimately exceed the old ±5 g bound. Keep a safety bound, but do
/// not truncate the learning signal at the observed residual scale.
const INNOVATION_LIMIT_GRAMS: f64 = 8.0;
const RESIDUAL_LIMIT_GRAMS: f64 = 15.0;
/// The observed post-stop tail is dominated by a roughly 10.3 g constant. The former 7.5 flow
/// coefficient implied 2.5 s of residual flow and was too steep and too confident for five shots.
const PRIOR_INTERCEPT_COEFFICIENT: f64 = 10.3;
const PRIOR_INTERCEPT_VARIANCE: f64 = 1.0;
/// Weak zero-mean flow prior: the observed `flow / 3` slope estimate was about 2, but its confidence
/// interval still crossed zero. The intercept carries the observed tail, and variance 4 lets the
/// data learn the slope without letting one unusual tail dominate the ten-coordinate update.
const PRIOR_FLOW_COEFFICIENT: f64 = 0.0;
const PRIOR_FLOW_VARIANCE: f64 = 4.0;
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
                .map(|i| match i {
                    0 => PRIOR_INTERCEPT_COEFFICIENT,
                    1 => PRIOR_FLOW_COEFFICIENT,
                    _ => 0.0,
                })
                .collect(),
            covariance: (0..N)
                .map(|i| {
                    (0..N)
                        .map(|j| {
                            if i == j {
                                match i {
                                    0 => PRIOR_INTERCEPT_VARIANCE,
                                    1 => PRIOR_FLOW_VARIANCE,
                                    _ => PRIOR_DEFAULT_VARIANCE,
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
        let Ok(m) = serde_json::from_value::<Self>(value.clone()) else {
            return Self::default();
        };
        // Schema 8 changes both the coordinates and the flow input. Carry the collected records, but
        // reset incompatible stored models to the new prior instead of reinterpreting old
        // coefficients on a different feature.
        if m.version != MODEL_VERSION
            || m.coefficients.len() != N
            || m.covariance.len() != N
            || m.coefficients
                .iter()
                .any(|x| !x.is_finite() || x.abs() > 100.0)
            || m.covariance.iter().enumerate().any(|(i, row)| {
                row.len() != N
                    || row.iter().any(|x| !x.is_finite())
                    || row.get(i).copied().unwrap_or(0.0) <= 0.0
            })
        {
            return Self::default();
        }
        for i in 0..N {
            for j in 0..N {
                if (m.covariance[i][j] - m.covariance[j][i]).abs() > 1e-5 {
                    return Self::default();
                }
            }
        }
        m
    }
    pub fn predict(&self, x: &[f64]) -> f64 {
        if x.len() != self.coefficients.len() {
            return 0.0;
        }
        self.coefficients
            .iter()
            .zip(x)
            .map(|(a, b)| a * b)
            .sum::<f64>()
            .clamp(0.0, RESIDUAL_LIMIT_GRAMS)
    }
    pub fn learn(&self, x: &[f64], y: f64) -> Self {
        if x.len() != N || x.iter().any(|value| !value.is_finite()) {
            return self.clone();
        }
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
    flow: f64,
    control_flow: Option<f64>,
    dose: f64,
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
    let control = control_flow.unwrap_or(0.0);
    let trend = control_flow
        .and_then(|value| control_flow_trend(samples, t, value))
        .unwrap_or(0.0);
    let ratio = if control_flow.is_some() && mean > 0.1 {
        control / mean - 1.0
    } else {
        0.0
    };
    let c = |v: f64| v.clamp(-3.0, 3.0);
    vec![
        1.0,
        c(flow / 3.0),
        c(mean / 3.0),
        c(duration / 30000.0),
        c(w / 40.0),
        c(dose / 18.0),
        c(num(pre, "timeSeconds") / 10.0),
        c(num(pre, "waitSeconds") / 10.0),
        c(num(ctx, "targetTemperatureC") / 100.0),
        c(num(ctx, "pressureSetting") / 10.0),
        c(trend / 3.0),
        c(ratio),
        c(num(ctx, "temperatureC") / 100.0),
    ]
}
