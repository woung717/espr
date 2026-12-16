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
/// Initial schema-9 model seeded from the learned catalog in the release app (33 shots).
/// Fresh installs, empty catalogs, and corrupt/incompatible stored models start from these exact
/// coefficients and covariance instead of the former hand-built intercept prior.
const INITIAL_COEFFICIENTS: [f64; N] = [
    5.574728824353627,
    8.547142480489295,
    -1.2901419410496895,
    1.8397655527077368,
    -1.088618366202303,
    -1.63074211165024,
    0.09161723624727224,
    0.5296670068917277,
    -0.783212932133295,
    -0.10238597079854224,
    -1.081445145930159,
    2.2127006649549283,
    -0.7737312427953811,
];
const INITIAL_COVARIANCE: [[f64; N]; N] = [
    [
        0.7007123630575787,
        -0.12734924189802957,
        -0.02807289707135116,
        -0.11148378884087304,
        -0.1084467967794552,
        -0.1407905017052919,
        0.007620871062773525,
        -0.0004530792257425704,
        -0.12705842953983332,
        -0.08358292386194445,
        -0.005554640906647461,
        0.022688684329638345,
        -0.12390210139874816,
    ],
    [
        -0.12734924189802932,
        0.3334822153191482,
        -0.18289266905568047,
        0.1174793890394002,
        0.024467000882356864,
        -0.020290507652966708,
        -0.009496814003505103,
        0.012569432039784865,
        -0.02290628092934569,
        -0.005851602319616986,
        0.02064425542722326,
        -0.07333436581153491,
        -0.02775435733741524,
    ],
    [
        -0.028072897071351164,
        -0.18289266905568047,
        0.23056927501265803,
        0.011437933143872024,
        -0.010225162751086031,
        -0.014495970255077774,
        0.01071436095900258,
        0.01098745719435172,
        -0.0020543938100680216,
        0.006874024069452126,
        -0.01652146148836443,
        0.030142671670542,
        -0.0010824766019938274,
    ],
    [
        -0.11148378884087304,
        0.1174793890394002,
        0.011437933143872024,
        0.16745598568160808,
        -0.02341306595260122,
        -0.01826782609423724,
        -0.0017858516596787025,
        -0.005551604504451096,
        -0.019209622586906425,
        -0.00297272055281609,
        0.0055212573073548255,
        0.003647195736490637,
        -0.01538091811172252,
    ],
    [
        -0.1084467967794552,
        0.02446700088235688,
        -0.01022516275108604,
        -0.02341306595260122,
        0.24413554597669643,
        -0.027868583662946565,
        0.002704894967400087,
        0.002218925343395969,
        -0.020031841516463054,
        -0.005149212403957147,
        -0.008638890226960837,
        0.017295246636126964,
        -0.020239336452249485,
    ],
    [
        -0.1407905017052919,
        -0.020290507652966708,
        -0.014495970255077774,
        -0.01826782609423724,
        -0.02786858366294656,
        0.2429598241864696,
        0.001468901411894361,
        -0.001929267407103149,
        -0.025259011387057245,
        -0.006463443144074908,
        -0.005347647799643775,
        0.009323246112112538,
        -0.025081422034263216,
    ],
    [
        0.00762087106277352,
        -0.009496814003505103,
        0.01071436095900258,
        -0.0017858516596787025,
        0.002704894967400085,
        0.0014689014118943614,
        0.09628059209287013,
        -0.07492573560917816,
        -0.002763145156493241,
        -0.021139241228948936,
        0.0009522083313254096,
        -0.0017492542566875042,
        -0.0005174988379199211,
    ],
    [
        -0.0004530792257425704,
        0.01256943203978486,
        0.01098745719435172,
        -0.005551604504451096,
        0.002218925343395969,
        -0.0019292674071031471,
        -0.07492573560917816,
        0.13410496416083836,
        -0.0027600490338068593,
        -0.02763880221927848,
        -0.00106893448824825,
        0.0027225132239130675,
        -0.0034075409136757454,
    ],
    [
        -0.12705842953983337,
        -0.022906280929345747,
        -0.00205439381006802,
        -0.019209622586906415,
        -0.020031841516463054,
        -0.025259011387057245,
        -0.0027631451564932396,
        -0.0027600490338068593,
        0.2540180166288616,
        -0.016282767993887125,
        -0.0011708110915411268,
        0.0022426646582095547,
        -0.02406263179847278,
    ],
    [
        -0.08358292386194445,
        -0.005851602319616989,
        0.0068740240694521275,
        -0.00297272055281609,
        -0.005149212403957147,
        -0.00646344314407491,
        -0.02113924122894893,
        -0.02763880221927848,
        -0.016282767993887125,
        0.16994664458648,
        0.011112723402664887,
        -0.018119301734055255,
        -0.016459410009411077,
    ],
    [
        -0.0055546409066474555,
        0.02064425542722326,
        -0.01652146148836443,
        0.005521257307354827,
        -0.008638890226960834,
        -0.005347647799643775,
        0.00095220833132541,
        -0.0010689344882482512,
        -0.001170811091541126,
        0.011112723402664887,
        0.13892818721566194,
        -0.03421146502358208,
        0.000207693884809347,
    ],
    [
        0.022688684329638345,
        -0.07333436581153491,
        0.030142671670542,
        0.00364719573649064,
        0.017295246636126967,
        0.009323246112112538,
        -0.001749254256687505,
        0.0027225132239130675,
        0.0022426646582095534,
        -0.018119301734055248,
        -0.03421146502358208,
        0.13331816838261587,
        0.00027285021202025584,
    ],
    [
        -0.12390210139874816,
        -0.02775435733741527,
        -0.0010824766019938278,
        -0.01538091811172252,
        -0.020239336452249485,
        -0.025081422034263216,
        -0.0005174988379199211,
        -0.003407540913675745,
        -0.02406263179847278,
        -0.016459410009411077,
        0.000207693884809346,
        0.0002728502120202567,
        0.25424869959765944,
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
