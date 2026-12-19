use serde::{Deserialize, Serialize};
use serde_json::Value;
/// Schema 10 keeps the thirteen coordinates with a plausible independent effect and moves every
/// flow-derived coordinate to canonical DOT-equivalent flow. Measurement latency, availability
/// flags and near-constant diagnostics stay in the raw records but are not model inputs.
pub const N: usize = 13;
pub const MODEL_VERSION: u32 = 10;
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

/// Project frozen historical decision features onto the thirteen schema-10 coordinates without
/// recomputing them from later observations. Schema 6-9 flow features are recomputed from the
/// replayed accepted samples by [`project_features_at`].
pub fn project_features(version: u32, features: &[f64]) -> Option<Vec<f64>> {
    let size = match version {
        MODEL_VERSION | 9 => N,
        8 => SCHEMA8_N,
        7 => SCHEMA7_N,
        6 => SCHEMA6_N,
        _ => return None,
    };
    if features.len() != size || features.iter().any(|v| !v.is_finite() || v.abs() > 3.0) {
        return None;
    }
    Some(match version {
        MODEL_VERSION | 9 => features.to_vec(),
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

/// Trend of canonical flow over at least one second.
pub fn canonical_flow_trend(samples: &[Sample], t: f64, current: f64) -> Option<f64> {
    let old = samples
        .iter()
        .rev()
        .find(|sample| t - sample.elapsed_ms >= 1000.0 && sample.canonical_flow.is_some())?;
    let seconds = (t - old.elapsed_ms) / 1000.0;
    (seconds > 0.0).then_some((current - old.canonical_flow?) / seconds)
}

fn current_canonical_flow(samples: &[Sample], t: f64) -> Option<f64> {
    samples
        .iter()
        .rev()
        .find(|sample| {
            sample.elapsed_ms <= t
                && sample
                    .canonical_flow
                    .is_some_and(|value| value.is_finite() && value >= 0.0)
        })
        .and_then(|sample| sample.canonical_flow)
}

/// One-second mean of canonical flow. Missing samples are omitted; if too few samples cover the
/// window the feature falls back to zero through the caller's missing-value policy.
pub fn canonical_flow_mean(samples: &[Sample], t: f64, current: Option<f64>) -> Option<f64> {
    let mut sum = 0.0;
    let mut count = 0usize;
    let mut earliest = t;
    for sample in samples {
        if sample.elapsed_ms > t || t - sample.elapsed_ms > 1000.0 {
            continue;
        }
        if let Some(value) = sample
            .canonical_flow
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
    (count >= 3 && t - earliest >= 500.0).then_some(sum / count as f64)
}

fn sample_temperature(samples: &[Sample], t: f64) -> Option<f64> {
    samples
        .iter()
        .rev()
        .filter(|sample| sample.elapsed_ms <= t)
        .find_map(|sample| sample.machine_context["temperatureC"].as_f64())
}

/// Project frozen features for a replayed record. Schema 6-9 records recompute all flow-derived
/// coordinates from accepted samples carrying replayed `canonical_flow` values at the decision
/// time. Schema 8 additionally recovers measured temperature from sample machine context.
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
    let current = current_canonical_flow(samples, t);
    projected[FLOW_INDEX] = canonical_flow_mean(samples, t, None)
        .map(|flow| (flow / 3.0).clamp(-3.0, 3.0))
        .unwrap_or(0.0);
    projected[10] = current
        .and_then(|flow| canonical_flow_trend(samples, t, flow))
        .map(|trend| (trend / 3.0).clamp(-3.0, 3.0))
        .unwrap_or(0.0);
    let mean = projected[2] * 3.0;
    projected[11] = if mean > 0.1 {
        current
            .map(|flow| (flow / mean - 1.0).clamp(-3.0, 3.0))
            .unwrap_or(0.0)
    } else {
        0.0
    };
    if version == 8
        && let Some(temperature) = sample_temperature(samples, t)
    {
        projected[12] = (temperature / 100.0).clamp(-3.0, 3.0);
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
/// Initial schema-10 seed generated offline by replaying the 33 eligible archived DOT shots from
/// the neutral prior (10.3 g intercept, covariance diagonal 0.2 with intercept variance 1.0 and
/// recent canonical-flow variance 4.0). Labels were retrained for the 3 s zero-flow hold: each
/// existing terminal zero-flow window was extended to 3 s by a fixed-seed simulation of the
/// observed late-tail drip distribution (exponential hazard fitted to stable-zero runs starting in
/// the final 15% of the post-stop tail, with empirical drip increments) and averaged over 200,000
/// simulations. Eligible IDs are ordered chronologically with ID tie-break (IDs SHA-256
/// `cd8dd4010d7c090be800f9422416a30140f3d154b4f33d2422f84a70a5e1ea5f`; archived record payloads
/// SHA-256 `85e320154fe15c878b4cb685c76a3ebf29d40528b2abb057a78b8e1a983bc843`; extended label
/// payload SHA-256 `496028eb9a5621df9821a27025ab67bdd98d3e040ce3bdf572ac7a257dda0c2e`). Fresh
/// installs, empty catalogs and incompatible schema-6..9 models reset to this seed.
const INITIAL_COEFFICIENTS: [f64; N] = [
    5.751230243382964,
    8.241206867692702,
    -1.2227956373527313,
    1.8343842906527703,
    -1.0638533835388486,
    -1.5587290517428527,
    0.03479182475356091,
    0.5107644645564566,
    -0.7878537414827336,
    -0.18440959213306476,
    -0.6098599195630567,
    2.7225249049160336,
    -0.7952674593155029,
];
const INITIAL_COVARIANCE: [[f64; N]; N] = [
    [
        0.7036832738806642,
        -0.1371476709631948,
        -0.025563794504237247,
        -0.11299951461479227,
        -0.10723584765851917,
        -0.1396447880916526,
        0.0064549095835251934,
        -0.0019190760523922288,
        -0.12644072288307048,
        -0.08368823738049237,
        0.0025868650339921986,
        0.03414903254208926,
        -0.12344824230233829,
    ],
    [
        -0.1371476709631949,
        0.36412475992684545,
        -0.19165217025329329,
        0.12356937862282989,
        0.022004540492903787,
        -0.02363463114279925,
        -0.006184851178166132,
        0.016769966180592365,
        -0.024892246485697773,
        -0.006172598155745916,
        -0.002399264797562235,
        -0.1039986354737978,
        -0.02938339120022654,
    ],
    [
        -0.02556379450423725,
        -0.19165217025329329,
        0.23166326781158872,
        0.009993803252268032,
        -0.009643028566200983,
        -0.013751257554403862,
        0.009304432427510162,
        0.009315058456476854,
        -0.0013803711578405434,
        0.008136064916157792,
        0.0008187620716061447,
        0.039664298359059554,
        -0.00045523332969338434,
    ],
    [
        -0.11299951461479227,
        0.12356937862282989,
        0.009993803252268034,
        0.16776510859947913,
        -0.024186001147385942,
        -0.018606694341327425,
        -0.0012796268378393583,
        -0.005279275158725333,
        -0.019670338347346147,
        -0.0034177523981890243,
        5.569807031550633e-05,
        -0.005107098314149516,
        -0.01584520359163915,
    ],
    [
        -0.10723584765851912,
        0.022004540492903815,
        -0.009643028566200983,
        -0.024186001147385935,
        0.24380766508726606,
        -0.02755161709199882,
        0.0024325744047898144,
        0.0015918823421106143,
        -0.019964968443914346,
        -0.005072136681951934,
        -0.000277221015330404,
        0.01784453948315237,
        -0.02019320229663998,
    ],
    [
        -0.1396447880916526,
        -0.023634631142799224,
        -0.01375125755440386,
        -0.018606694341327425,
        -0.02755161709199882,
        0.24335314706400127,
        0.0010909652061340325,
        -0.0023983968074532402,
        -0.02510745249450795,
        -0.0065667572863087696,
        0.00020801094907787178,
        0.013412130660469307,
        -0.024987625492196134,
    ],
    [
        0.0064549095835251934,
        -0.006184851178166132,
        0.009304432427510162,
        -0.001279626837839359,
        0.002432574404789814,
        0.0010909652061340325,
        0.09649533884415915,
        -0.07510129329951797,
        -0.0029233761896182648,
        -0.020797627096892733,
        0.0041644765383577935,
        -0.006085808704431292,
        -0.0006322209991513979,
    ],
    [
        -0.0019190760523922286,
        0.01676996618059236,
        0.009315058456476854,
        -0.00527927515872533,
        0.0015918823421106148,
        -0.0023983968074532385,
        -0.07510129329951795,
        0.13510339667700708,
        -0.0028899798667152365,
        -0.026843063569762203,
        -0.01177972016821254,
        -0.0005202499577965084,
        -0.003473726841510602,
    ],
    [
        -0.12644072288307048,
        -0.024892246485697732,
        -0.0013803711578405417,
        -0.019670338347346144,
        -0.019964968443914346,
        -0.025107452494507954,
        -0.0029233761896182643,
        -0.0028899798667152365,
        0.2541698462030362,
        -0.016147111845636632,
        -0.0007277516022732058,
        0.004022671392620158,
        -0.02390792611110434,
    ],
    [
        -0.08368823738049237,
        -0.006172598155745916,
        0.008136064916157794,
        -0.003417752398189019,
        -0.005072136681951934,
        -0.0065667572863087696,
        -0.020797627096892736,
        -0.026843063569762203,
        -0.016147111845636632,
        0.16981078592820184,
        -0.0027482229010272127,
        -0.018058840433694226,
        -0.016269571410581826,
    ],
    [
        0.0025868650339921947,
        -0.002399264797562227,
        0.0008187620716061483,
        5.569807031550151e-05,
        -0.000277221015330404,
        0.00020801094907787346,
        0.0041644765383577935,
        -0.011779720168212535,
        -0.0007277516022732046,
        -0.002748222901027214,
        0.14606375594589935,
        -0.030274522018402,
        -0.000653236149932435,
    ],
    [
        0.03414903254208926,
        -0.10399863547379777,
        0.039664298359059554,
        -0.005107098314149516,
        0.017844539483152365,
        0.013412130660469307,
        -0.006085808704431292,
        -0.0005202499577965087,
        0.004022671392620159,
        -0.018058840433694226,
        -0.030274522018401986,
        0.16053032357295727,
        0.0015667720394075082,
    ],
    [
        -0.12344824230233828,
        -0.02938339120022654,
        -0.0004552333296933845,
        -0.015845203591639153,
        -0.02019320229663998,
        -0.02498762549219612,
        -0.0006322209991513984,
        -0.003473726841510602,
        -0.02390792611110434,
        -0.016269571410581826,
        -0.0006532361499324348,
        0.001566772039407508,
        0.25441810734870335,
    ],
];
const INITIAL_LEARNED_SHOTS: u64 = 33;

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
            coefficients: INITIAL_COEFFICIENTS.to_vec(),
            covariance: INITIAL_COVARIANCE.iter().map(|row| row.to_vec()).collect(),
            learned_shots: INITIAL_LEARNED_SHOTS,
        }
    }
}
impl Model {
    pub fn load(value: &Value) -> Self {
        let Ok(m) = serde_json::from_value::<Self>(value.clone()) else {
            return Self::default();
        };
        // Schema 8 changes both the coordinates and the flow input. Carry the collected records, but
        // reset incompatible stored models to the default initial model instead of reinterpreting
        // old coefficients on a different feature.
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
    #[serde(default)]
    pub canonical_flow: Option<f64>,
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
    canonical_flow: Option<f64>,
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
    let flow = canonical_flow
        .filter(|value| value.is_finite() && *value >= 0.0)
        .unwrap_or(0.0);
    let recent_mean = canonical_flow_mean(samples, t, canonical_flow).unwrap_or(0.0);
    let trend = canonical_flow
        .filter(|value| value.is_finite() && *value >= 0.0)
        .and_then(|value| canonical_flow_trend(samples, t, value))
        .unwrap_or(0.0);
    let ratio = if canonical_flow.is_some() && mean > 0.1 {
        flow / mean - 1.0
    } else {
        0.0
    };
    let c = |v: f64| v.clamp(-3.0, 3.0);
    vec![
        1.0,
        c(recent_mean / 3.0),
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
