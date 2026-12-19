use crate::math::Sample;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::VecDeque;

pub const MIN_IDLE_SPAN_MS: f64 = 1000.0;
pub const MIN_IDLE_SAMPLES: usize = 10;
pub const GRID_TOLERANCE_GRAMS: f64 = 0.001;
pub const IDLE_SPAN_TOLERANCE_GRAMS: f64 = 0.1;
pub const MAX_IDLE_REVERSALS: usize = 1;
pub const DEFAULT_HYSTERESIS_GRAMS: f64 = 0.02;
pub const MIN_HYSTERESIS_GRAMS: f64 = 0.001;
pub const MAX_HYSTERESIS_GRAMS: f64 = 0.049;
pub const MIN_MEDIAN_WINDOW: usize = 3;
pub const MAX_MEDIAN_WINDOW: usize = 7;
pub const MAX_CONFIRMATION_SAMPLES: usize = 2;
pub const FLOW_WINDOW_MS: f64 = 1000.0;
pub const MIN_FLOW_TOLERANCE_MS: f64 = 300.0;
pub const FLOW_TOLERANCE_FACTOR: f64 = 1.5;
const DEFAULT_INTERVAL_MS: f64 = 100.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConditioningMode {
    Passthrough,
    Stabilized,
}

impl ConditioningMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Passthrough => "passthrough",
            Self::Stabilized => "stabilized",
        }
    }
    pub fn fallback_for_model(model: &str) -> Self {
        if matches!(model, "BOOKOO_THEMIS_ULTRA" | "BOOKOO_THEMIS_MINI") {
            Self::Stabilized
        } else {
            Self::Passthrough
        }
    }
}

pub fn grams_to_deci(grams: f64) -> f64 {
    grams * 10.0
}
pub fn deci_to_grams(deci: i64) -> f64 {
    deci as f64 / 10.0
}
pub fn round_deci(deci: f64) -> i64 {
    deci.round() as i64
}
pub fn grid_residual_grams(grams: f64) -> f64 {
    ((grams * 10.0) - (grams * 10.0).round()).abs() / 10.0
}
pub fn is_grid_aligned(grams: f64) -> bool {
    grid_residual_grams(grams) <= GRID_TOLERANCE_GRAMS + 1e-9
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StabilizedParams {
    pub median_window: usize,
    pub hysteresis_grams: f64,
    pub confirmation_samples: usize,
}
impl Default for StabilizedParams {
    fn default() -> Self {
        Self {
            median_window: MIN_MEDIAN_WINDOW,
            hysteresis_grams: DEFAULT_HYSTERESIS_GRAMS,
            confirmation_samples: 1,
        }
    }
}
impl StabilizedParams {
    pub fn sanitized(mut self) -> Self {
        self.median_window = self
            .median_window
            .clamp(MIN_MEDIAN_WINDOW, MAX_MEDIAN_WINDOW);
        if self.median_window.is_multiple_of(2) {
            self.median_window = (self.median_window + 1).min(MAX_MEDIAN_WINDOW);
            if self.median_window.is_multiple_of(2) {
                self.median_window = MAX_MEDIAN_WINDOW;
            }
        }
        self.confirmation_samples = self.confirmation_samples.clamp(1, MAX_CONFIRMATION_SAMPLES);
        if !self.hysteresis_grams.is_finite() || self.hysteresis_grams <= 0.0 {
            self.hysteresis_grams = DEFAULT_HYSTERESIS_GRAMS;
        }
        self.hysteresis_grams = self
            .hysteresis_grams
            .clamp(MIN_HYSTERESIS_GRAMS, MAX_HYSTERESIS_GRAMS);
        self
    }
    fn hysteresis_deci(self) -> f64 {
        self.hysteresis_grams * 10.0
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdleSample {
    pub elapsed_ms: f64,
    pub weight_grams: f64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdleMetrics {
    pub sample_count: usize,
    pub span_ms: f64,
    pub median_interval_ms: f64,
    pub interval_jitter_ms: f64,
    pub grid_aligned_count: usize,
    pub grid_misaligned_count: usize,
    pub alignment_ratio: f64,
    pub max_grid_residual_grams: f64,
    pub min_weight_grams: f64,
    pub max_weight_grams: f64,
    pub span_grams: f64,
    pub median_weight_grams: f64,
    pub mad_grams: f64,
    pub state_changes: usize,
    pub state_changes_per_second: f64,
    pub reversal_count: usize,
    pub max_run_length: usize,
}

fn median(values: &mut [f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    values.sort_by(f64::total_cmp);
    let mid = values.len() / 2;
    if values.len().is_multiple_of(2) {
        (values[mid - 1] + values[mid]) / 2.0
    } else {
        values[mid]
    }
}

fn median_owned(mut values: Vec<f64>) -> f64 {
    median(&mut values)
}

pub fn idle_metrics(samples: &[IdleSample]) -> IdleMetrics {
    if samples.is_empty() {
        return IdleMetrics::default();
    }
    let count = samples.len();
    let first_t = samples[0].elapsed_ms;
    let last_t = samples[count - 1].elapsed_ms;
    let span_ms = (last_t - first_t).max(0.0);
    let intervals: Vec<f64> = samples
        .windows(2)
        .filter_map(|pair| {
            let dt = pair[1].elapsed_ms - pair[0].elapsed_ms;
            (dt > 0.0 && dt.is_finite()).then_some(dt)
        })
        .collect();
    let median_interval_ms = if intervals.is_empty() {
        0.0
    } else {
        median_owned(intervals.clone())
    };
    let interval_jitter_ms = if intervals.is_empty() {
        0.0
    } else {
        median_owned(
            intervals
                .iter()
                .map(|dt| (dt - median_interval_ms).abs())
                .collect(),
        )
    };
    let aligned = samples
        .iter()
        .filter(|sample| is_grid_aligned(sample.weight_grams))
        .count();
    let max_grid_residual_grams = samples
        .iter()
        .map(|sample| grid_residual_grams(sample.weight_grams))
        .fold(0.0, f64::max);
    let min_weight_grams = samples
        .iter()
        .map(|sample| sample.weight_grams)
        .fold(f64::INFINITY, f64::min);
    let max_weight_grams = samples
        .iter()
        .map(|sample| sample.weight_grams)
        .fold(f64::NEG_INFINITY, f64::max);
    let span_grams = (max_weight_grams - min_weight_grams).max(0.0);
    let median_weight_grams = median_owned(samples.iter().map(|s| s.weight_grams).collect());
    let mad_grams = median_owned(
        samples
            .iter()
            .map(|sample| (sample.weight_grams - median_weight_grams).abs())
            .collect(),
    );
    let levels: Vec<i64> = samples
        .iter()
        .map(|sample| round_deci(grams_to_deci(sample.weight_grams)))
        .collect();
    let mut state_changes = 0usize;
    let mut reversal_count = 0usize;
    let mut max_run_length = 1usize;
    let mut run_length = 1usize;
    let mut last_level = levels[0];
    let mut last_direction = 0i8;
    for &level in &levels[1..] {
        if level == last_level {
            run_length += 1;
            max_run_length = max_run_length.max(run_length);
        } else {
            state_changes += 1;
            let direction = if level > last_level { 1 } else { -1 };
            if last_direction != 0 && direction != last_direction {
                reversal_count += 1;
            }
            last_direction = direction;
            last_level = level;
            run_length = 1;
        }
    }
    let seconds = span_ms / 1000.0;
    IdleMetrics {
        sample_count: count,
        span_ms,
        median_interval_ms,
        interval_jitter_ms,
        grid_aligned_count: aligned,
        grid_misaligned_count: count - aligned,
        alignment_ratio: aligned as f64 / count as f64,
        max_grid_residual_grams,
        min_weight_grams,
        max_weight_grams,
        span_grams,
        median_weight_grams,
        mad_grams,
        state_changes,
        state_changes_per_second: if seconds > 0.0 {
            state_changes as f64 / seconds
        } else {
            0.0
        },
        reversal_count,
        max_run_length,
    }
}

/// Provisional deterministic mapping from measured idle noise to bounded parameters. Persistent
/// noise prefers a longer median window or a second confirmation sample; hysteresis stays below
/// the 0.05 g rounding margin and clean 0.1 g steps remain reachable.
pub fn adaptive_params(metrics: &IdleMetrics) -> StabilizedParams {
    let mut window = 3usize;
    if metrics.max_run_length >= 4 || metrics.reversal_count >= 4 || metrics.span_grams > 0.2 {
        window = 5;
    }
    if metrics.max_run_length >= 6
        || metrics.reversal_count >= 8
        || metrics.span_grams > 0.4
        || metrics.mad_grams > 0.1
    {
        window = 7;
    }
    let confirmation_samples =
        if metrics.state_changes_per_second >= 0.5 || metrics.reversal_count >= 2 {
            2
        } else {
            1
        };
    let hysteresis_grams = if metrics.mad_grams < 0.005 {
        0.01
    } else if metrics.mad_grams >= 0.05 {
        0.03
    } else {
        DEFAULT_HYSTERESIS_GRAMS
    };
    StabilizedParams {
        median_window: window,
        hysteresis_grams,
        confirmation_samples,
    }
    .sanitized()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConditioningDecision {
    pub mode: ConditioningMode,
    pub source: String,
    pub fallback: bool,
    pub metrics: Option<IdleMetrics>,
    pub params: Option<StabilizedParams>,
}

pub struct IdleClassifier {
    fallback_mode: ConditioningMode,
    samples: Vec<IdleSample>,
    decision: Option<ConditioningDecision>,
}
impl IdleClassifier {
    pub fn new(fallback_mode: ConditioningMode) -> Self {
        Self {
            fallback_mode,
            samples: vec![],
            decision: None,
        }
    }
    pub fn reset(&mut self) {
        self.samples.clear();
        self.decision = None;
    }
    pub fn fallback_mode(&self) -> ConditioningMode {
        self.fallback_mode
    }
    pub fn decision(&self) -> Option<&ConditioningDecision> {
        self.decision.as_ref()
    }
    pub fn set_decision(&mut self, decision: ConditioningDecision) {
        self.decision = Some(decision);
    }
    pub fn observe(&mut self, elapsed_ms: f64, weight_grams: f64) {
        if self.decision.is_some() || !elapsed_ms.is_finite() || !weight_grams.is_finite() {
            return;
        }
        self.samples.push(IdleSample {
            elapsed_ms,
            weight_grams,
        });
        if self.samples.len() > 5000 {
            let excess = self.samples.len() - 5000;
            self.samples.drain(..excess);
        }
        if self.samples.len() < MIN_IDLE_SAMPLES {
            return;
        }
        let span_ms = self.samples.last().unwrap().elapsed_ms - self.samples[0].elapsed_ms;
        if span_ms < MIN_IDLE_SPAN_MS {
            return;
        }
        let metrics = idle_metrics(&self.samples);
        let mode = if metrics.grid_misaligned_count == 0
            && metrics.span_grams <= IDLE_SPAN_TOLERANCE_GRAMS + 1e-9
            && metrics.reversal_count <= MAX_IDLE_REVERSALS
        {
            ConditioningMode::Passthrough
        } else {
            ConditioningMode::Stabilized
        };
        self.decision = Some(ConditioningDecision {
            mode,
            source: "idle".into(),
            fallback: false,
            params: (mode == ConditioningMode::Stabilized).then(|| adaptive_params(&metrics)),
            metrics: Some(metrics),
        });
    }
    pub fn observed_metrics(&self) -> Option<IdleMetrics> {
        (self.samples.len() >= 2).then(|| idle_metrics(&self.samples))
    }
    pub fn fallback_decision(&self) -> ConditioningDecision {
        ConditioningDecision {
            mode: self.fallback_mode,
            source: "fallback".into(),
            fallback: true,
            metrics: self.observed_metrics(),
            params: (self.fallback_mode == ConditioningMode::Stabilized)
                .then(StabilizedParams::default),
        }
    }
    pub fn effective_decision(&self) -> ConditioningDecision {
        self.decision
            .clone()
            .unwrap_or_else(|| self.fallback_decision())
    }
}

pub struct Conditioner {
    mode: ConditioningMode,
    params: StabilizedParams,
    window: VecDeque<f64>,
    level: Option<i64>,
    pending_direction: i8,
    pending_count: usize,
}
impl Conditioner {
    pub fn new(mode: ConditioningMode, params: StabilizedParams) -> Self {
        Self {
            mode,
            params: params.sanitized(),
            window: VecDeque::new(),
            level: None,
            pending_direction: 0,
            pending_count: 0,
        }
    }
    pub fn mode(&self) -> ConditioningMode {
        self.mode
    }
    pub fn params(&self) -> StabilizedParams {
        self.params
    }
    pub fn reset(&mut self) {
        self.window.clear();
        self.level = None;
        self.pending_direction = 0;
        self.pending_count = 0;
    }
    pub fn push_grams(&mut self, grams: f64) -> i64 {
        self.push_deci(grams_to_deci(grams))
    }
    pub fn push_deci(&mut self, raw_deci: f64) -> i64 {
        if !raw_deci.is_finite() {
            return self.level.unwrap_or(0);
        }
        match self.mode {
            ConditioningMode::Passthrough => round_deci(raw_deci),
            ConditioningMode::Stabilized => self.push_stabilized(raw_deci),
        }
    }
    fn push_stabilized(&mut self, raw_deci: f64) -> i64 {
        let window_len = self.params.median_window;
        self.window.push_back(raw_deci);
        while self.window.len() > window_len {
            self.window.pop_front();
        }
        let candidate = median_owned(self.window.iter().copied().collect());
        let Some(level) = self.level else {
            let initial = round_deci(candidate);
            self.level = Some(initial);
            return initial;
        };
        // Compare the real-valued median candidate before producing the integer output level.
        // Pre-rounding the candidate would erase the hysteresis band.
        let h_deci = self.params.hysteresis_deci();
        let direction = if candidate >= level as f64 + 0.5 + h_deci {
            1
        } else if candidate <= level as f64 - 0.5 - h_deci {
            -1
        } else {
            0
        };
        if direction == 0 {
            self.pending_direction = 0;
            self.pending_count = 0;
            return level;
        }
        if self.pending_direction == direction {
            self.pending_count += 1;
        } else {
            self.pending_direction = direction;
            self.pending_count = 1;
        }
        if self.pending_count >= self.params.confirmation_samples {
            let rounded = round_deci(candidate);
            let next = if direction > 0 {
                rounded.max(level + 1)
            } else {
                rounded.min(level - 1)
            };
            self.level = Some(next);
            self.pending_direction = 0;
            self.pending_count = 0;
            return next;
        }
        level
    }
}

pub struct CanonicalFlowTracker {
    start_ms: f64,
    samples: Vec<(f64, i64)>,
    intervals: Vec<f64>,
    last_time: Option<f64>,
    median_interval_ms: Option<f64>,
    tolerance_ms: Option<f64>,
}
impl CanonicalFlowTracker {
    pub fn new(start_ms: f64) -> Self {
        Self {
            start_ms,
            samples: vec![],
            intervals: vec![],
            last_time: None,
            median_interval_ms: None,
            tolerance_ms: None,
        }
    }
    pub fn median_interval_ms(&self) -> Option<f64> {
        self.median_interval_ms
    }
    pub fn tolerance_ms(&self) -> Option<f64> {
        self.tolerance_ms
    }
    pub fn push(&mut self, elapsed_ms: f64, weight_deci: i64) -> Option<i64> {
        if !elapsed_ms.is_finite() {
            return None;
        }
        if let Some(last) = self.last_time
            && elapsed_ms > last
        {
            self.intervals.push(elapsed_ms - last);
        }
        self.last_time = Some(elapsed_ms);
        self.samples.push((elapsed_ms, weight_deci));
        let interval = if self.intervals.is_empty() {
            DEFAULT_INTERVAL_MS
        } else {
            median_owned(self.intervals.clone())
        };
        let tolerance = (FLOW_TOLERANCE_FACTOR * interval).max(MIN_FLOW_TOLERANCE_MS);
        self.median_interval_ms = Some(interval);
        self.tolerance_ms = Some(tolerance);
        if elapsed_ms - self.start_ms < FLOW_WINDOW_MS {
            return Some(weight_deci.max(0));
        }
        let target = elapsed_ms - FLOW_WINDOW_MS;
        let nearest = self
            .samples
            .iter()
            .filter(|(time, _)| *time <= elapsed_ms)
            .min_by(|left, right| (left.0 - target).abs().total_cmp(&(right.0 - target).abs()))?;
        if (nearest.0 - target).abs() > tolerance {
            return None;
        }
        Some((weight_deci - nearest.1).max(0))
    }
}

/// Reconstruct conditioned weights and canonical flow for an older persisted record. The stored
/// record is not modified; this copy is only used to replay model features.
pub fn replay_samples(
    raw: &[Sample],
    mode: ConditioningMode,
    params: StabilizedParams,
    extraction_start_ms: Option<f64>,
    decision_ms: f64,
) -> Vec<Sample> {
    let first = raw
        .iter()
        .filter(|sample| {
            sample.elapsed_ms.is_finite()
                && sample.elapsed_ms <= decision_ms
                && extraction_start_ms.is_none_or(|start| sample.elapsed_ms >= start)
        })
        .map(|sample| sample.elapsed_ms)
        .next();
    let Some(first_time) = first else {
        return vec![];
    };
    let start = extraction_start_ms.unwrap_or(first_time);
    let mut conditioner = Conditioner::new(mode, params);
    let mut flow = CanonicalFlowTracker::new(start);
    let mut out = vec![];
    for sample in raw.iter().filter(|sample| {
        sample.elapsed_ms.is_finite()
            && sample.elapsed_ms <= decision_ms
            && sample.elapsed_ms >= start
    }) {
        let weight_deci = conditioner.push_grams(sample.weight_grams);
        let canonical_deci = flow.push(sample.elapsed_ms, weight_deci);
        let mut replayed = sample.clone();
        replayed.weight_grams = deci_to_grams(weight_deci);
        replayed.canonical_flow = canonical_deci.map(|deci| deci as f64 / 10.0);
        out.push(replayed);
    }
    out
}

pub fn conditioning_value_json(metrics: Option<&IdleMetrics>) -> Value {
    metrics
        .map(|metrics| serde_json::to_value(metrics).unwrap_or(Value::Null))
        .unwrap_or(Value::Null)
}

pub fn decision_diagnostics(
    decision: Option<&ConditioningDecision>,
    observed: Option<&IdleMetrics>,
) -> Value {
    let mode = decision
        .map(|decision| decision.mode.as_str())
        .unwrap_or("unknown");
    let source = decision
        .map(|decision| decision.source.as_str())
        .unwrap_or("pending");
    let params = decision.and_then(|decision| decision.params);
    let metrics = decision
        .and_then(|decision| decision.metrics.as_ref())
        .or(observed);
    json!({
        "mode": mode,
        "source": source,
        "fallback": decision.is_some_and(|decision| decision.fallback),
        "locked": decision.is_some(),
        "idleMetrics": conditioning_value_json(metrics),
        "parameters": params.map(|params| json!({
            "medianWindow": params.median_window,
            "hysteresisGrams": params.hysteresis_grams,
            "confirmationSamples": params.confirmation_samples,
        })),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::hint::black_box;

    fn idle_sequence(level: f64, offsets: &[f64], interval_ms: f64) -> Vec<IdleSample> {
        offsets
            .iter()
            .enumerate()
            .map(|(index, offset)| IdleSample {
                elapsed_ms: index as f64 * interval_ms,
                weight_grams: level + offset,
            })
            .collect()
    }

    #[test]
    fn deci_conversion_and_grid_alignment_are_exact_on_tenths() {
        for level in -50..=200 {
            let grams = level as f64 / 10.0;
            assert_eq!(round_deci(grams_to_deci(grams)), level);
            assert!(is_grid_aligned(grams));
            assert!((deci_to_grams(level) - grams).abs() < 1e-12);
        }
        assert!(!is_grid_aligned(1.005));
        assert!(!is_grid_aligned(1.02));
        assert!(is_grid_aligned(1.0005));
    }

    #[test]
    fn passthrough_conditioner_is_bit_exact_on_the_grid() {
        let mut conditioner = Conditioner::new(ConditioningMode::Passthrough, Default::default());
        for grams in [0.0, 0.1, 1.2, 19.8, -0.1, 200.0] {
            assert_eq!(
                deci_to_grams(conditioner.push_grams(grams)),
                (grams * 10.0).round() / 10.0
            );
        }
    }

    #[test]
    fn stabilized_hysteresis_compares_the_real_candidate_and_keeps_clean_steps_reachable() {
        let mut conditioner = Conditioner::new(
            ConditioningMode::Stabilized,
            StabilizedParams {
                median_window: 3,
                hysteresis_grams: 0.02,
                confirmation_samples: 1,
            },
        );
        // Seed the output level at 10.0 g.
        for _ in 0..3 {
            conditioner.push_deci(100.0);
        }
        // 10.06 g is below the 10.0 -> 10.1 threshold (100 + 0.5 + 0.2).
        for _ in 0..3 {
            assert_eq!(conditioner.push_deci(100.6), 100);
        }
        // 10.075 g crosses the boundary and rounds to 10.1 g once the window median moves.
        assert_eq!(conditioner.push_deci(100.75), 100);
        assert_eq!(conditioner.push_deci(100.75), 101);
        assert_eq!(conditioner.push_deci(100.75), 101);
        // The downward boundary uses the same real-valued comparison and sign rules.
        let mut down = Conditioner::new(
            ConditioningMode::Stabilized,
            StabilizedParams {
                median_window: 3,
                hysteresis_grams: 0.02,
                confirmation_samples: 1,
            },
        );
        for _ in 0..3 {
            down.push_deci(100.0);
        }
        for _ in 0..3 {
            assert_eq!(down.push_deci(99.4), 100);
        }
        let downward: Vec<_> = (0..3).map(|_| down.push_deci(99.2)).collect();
        assert_eq!(downward, vec![100, 99, 99]);
        // A clean 0.1 g step still passes with any hysteresis margin below 0.05 g.
        for h in [0.001, 0.01, 0.049] {
            let params = StabilizedParams {
                median_window: 3,
                hysteresis_grams: h,
                confirmation_samples: 1,
            }
            .sanitized();
            assert!(params.hysteresis_grams < 0.05);
            let mut conditioner = Conditioner::new(ConditioningMode::Stabilized, params);
            for _ in 0..3 {
                conditioner.push_deci(100.0);
            }
            let mut outputs = vec![];
            for _ in 0..3 {
                outputs.push(conditioner.push_deci(101.0));
            }
            assert_eq!(outputs, vec![100, 101, 101]);
            let mut down = Conditioner::new(ConditioningMode::Stabilized, params);
            for _ in 0..3 {
                down.push_deci(100.0);
            }
            let mut outputs = vec![];
            for _ in 0..3 {
                outputs.push(down.push_deci(99.0));
            }
            assert_eq!(outputs, vec![100, 99, 99]);
        }
    }

    #[test]
    fn stabilized_confirmation_is_capped_at_two_samples() {
        let params = StabilizedParams {
            median_window: 3,
            hysteresis_grams: 0.02,
            confirmation_samples: 5,
        }
        .sanitized();
        assert_eq!(params.confirmation_samples, MAX_CONFIRMATION_SAMPLES);
        let mut conditioner = Conditioner::new(ConditioningMode::Stabilized, params);
        for _ in 0..3 {
            conditioner.push_deci(100.0);
        }
        let mut outputs = vec![];
        for _ in 0..3 {
            outputs.push(conditioner.push_deci(101.0));
        }
        // The median crosses on the second step; confirmation=2 updates on the next sample.
        assert_eq!(outputs, vec![100, 100, 101]);
    }

    #[test]
    fn adaptive_parameters_stay_bounded_for_extreme_metrics() {
        let metrics = IdleMetrics {
            sample_count: 100,
            span_ms: 10_000.0,
            span_grams: 10.0,
            mad_grams: 5.0,
            state_changes: 500,
            state_changes_per_second: 50.0,
            reversal_count: 200,
            max_run_length: 50,
            ..IdleMetrics::default()
        };
        let params = adaptive_params(&metrics);
        assert!((MIN_MEDIAN_WINDOW..=MAX_MEDIAN_WINDOW).contains(&params.median_window));
        assert_eq!(params.median_window % 2, 1);
        assert!((0.0..0.05).contains(&params.hysteresis_grams));
        assert!((1..=2).contains(&params.confirmation_samples));
    }

    #[test]
    fn idle_classifier_passes_clean_aligned_streams_and_stabilizes_noise() {
        let clean: Vec<_> = (0..12)
            .map(|i| IdleSample {
                elapsed_ms: i as f64 * 100.0,
                weight_grams: 10.0,
            })
            .collect();
        let metrics = idle_metrics(&clean);
        assert_eq!(metrics.grid_misaligned_count, 0);
        let mut classifier = IdleClassifier::new(ConditioningMode::Stabilized);
        for sample in &clean {
            classifier.observe(sample.elapsed_ms, sample.weight_grams);
        }
        let decision = classifier.decision().unwrap();
        assert_eq!(decision.mode, ConditioningMode::Passthrough);
        assert!(!decision.fallback);

        for noisy in [
            idle_sequence(
                10.0,
                &[
                    0.0, 0.02, -0.02, 0.01, 0.0, 0.02, -0.01, 0.0, 0.01, 0.0, 0.02,
                ],
                100.0,
            ),
            idle_sequence(
                10.0,
                &[0.0, 0.1, 0.2, 0.1, 0.0, 0.1, 0.2, 0.1, 0.0, 0.1, 0.2],
                100.0,
            ),
            idle_sequence(
                10.0,
                &[0.0, 0.1, 0.0, 0.1, 0.0, 0.1, 0.0, 0.1, 0.0, 0.1, 0.0],
                100.0,
            ),
        ] {
            let mut classifier = IdleClassifier::new(ConditioningMode::Passthrough);
            for sample in &noisy {
                classifier.observe(sample.elapsed_ms, sample.weight_grams);
            }
            let decision = classifier.decision().unwrap();
            assert_eq!(decision.mode, ConditioningMode::Stabilized);
            assert!(decision.params.is_some());
        }
    }

    #[test]
    fn idle_classifier_requires_enough_evidence_and_latches_once_decided() {
        let mut classifier = IdleClassifier::new(ConditioningMode::Passthrough);
        for index in 0..5 {
            classifier.observe(index as f64 * 100.0, 0.0);
        }
        assert!(classifier.decision().is_none());
        assert_eq!(
            classifier.effective_decision().mode,
            ConditioningMode::Passthrough
        );
        assert!(classifier.effective_decision().fallback);
        for index in 5..12 {
            classifier.observe(index as f64 * 100.0, 0.0);
        }
        assert_eq!(
            classifier.decision().unwrap().mode,
            ConditioningMode::Passthrough
        );
        let before = classifier.decision().unwrap().clone();
        for index in 12..100 {
            classifier.observe(index as f64 * 100.0, 50.0);
        }
        assert_eq!(classifier.decision().unwrap().mode, before.mode);
        assert_eq!(classifier.decision().unwrap().source, "idle");
        classifier.reset();
        assert!(classifier.decision().is_none());
    }

    #[test]
    fn canonical_flow_uses_tare_zero_first_second_and_nearest_sample_later() {
        let mut tracker = CanonicalFlowTracker::new(0.0);
        assert_eq!(tracker.push(0.0, 0), Some(0));
        assert_eq!(tracker.push(200.0, 10), Some(10));
        assert_eq!(tracker.push(400.0, 12), Some(12));
        // At 1.2 s the 1 s lag target is 0.2 s: nearest accepted sample holds 10 deci-grams.
        assert_eq!(tracker.push(1200.0, 15), Some(5));
        assert_eq!(tracker.push(1400.0, 12), Some(0));
        // Nearer accepted sample (not always the latest) is selected.
        let mut tracker = CanonicalFlowTracker::new(0.0);
        tracker.push(0.0, 0);
        tracker.push(200.0, 20);
        tracker.push(500.0, 50);
        tracker.push(1000.0, 100);
        // At 1.3 s the target is 0.3 s: 0.2 s is nearer than 0.5 s.
        assert_eq!(tracker.push(1300.0, 105), Some(85));
    }

    #[test]
    fn canonical_flow_requires_a_sample_within_timing_tolerance() {
        let mut tracker = CanonicalFlowTracker::new(0.0);
        for index in 0..=4 {
            assert_eq!(tracker.push(index as f64 * 100.0, index), Some(index));
        }
        // At 1.5 s the target is 0.5 s; the nearest accepted sample is 0.4 s within the 300 ms
        // tolerance, so flow is the one-second weight difference.
        assert_eq!(tracker.push(1500.0, 11), Some(7));
        let mut sparse = CanonicalFlowTracker::new(0.0);
        sparse.push(100.0, 0);
        sparse.push(500.0, 0);
        sparse.push(900.0, 0);
        sparse.push(1300.0, 0);
        // Median interval 400 ms gives tolerance 600 ms.
        let flow = sparse.push(2200.0, 7);
        assert_eq!(flow, Some(7));
        let mut gap = CanonicalFlowTracker::new(0.0);
        gap.push(0.0, 0);
        gap.push(100.0, 0);
        gap.push(200.0, 0);
        // Target 0.6 s is 400 ms away from the nearest accepted sample: outside 300 ms.
        // Keep the median interval at 100 ms despite the long gap being added this sample.
        assert_eq!(gap.push(1600.0, 9), None);
        assert_eq!(gap.tolerance_ms(), Some(300.0));
    }

    #[test]
    fn replay_applies_conditioning_and_canonical_flow_without_mutating_input() {
        let samples = vec![
            Sample {
                elapsed_ms: 500.0,
                weight_grams: 5.0,
                reported_flow: None,
                control_flow: None,
                canonical_flow: None,
                predicted_final_grams: None,
                latency: Value::Null,
                machine_context: Value::Null,
            },
            Sample {
                elapsed_ms: 1000.0,
                weight_grams: 3.4,
                reported_flow: None,
                control_flow: None,
                canonical_flow: None,
                predicted_final_grams: None,
                latency: Value::Null,
                machine_context: Value::Null,
            },
            Sample {
                elapsed_ms: 1200.0,
                weight_grams: 3.6,
                reported_flow: None,
                control_flow: None,
                canonical_flow: None,
                predicted_final_grams: None,
                latency: Value::Null,
                machine_context: Value::Null,
            },
            Sample {
                elapsed_ms: 1500.0,
                weight_grams: 3.7,
                reported_flow: None,
                control_flow: None,
                canonical_flow: None,
                predicted_final_grams: None,
                latency: Value::Null,
                machine_context: Value::Null,
            },
            Sample {
                elapsed_ms: 2000.0,
                weight_grams: 3.7,
                reported_flow: None,
                control_flow: None,
                canonical_flow: None,
                predicted_final_grams: None,
                latency: Value::Null,
                machine_context: Value::Null,
            },
        ];
        let out = replay_samples(
            &samples,
            ConditioningMode::Passthrough,
            Default::default(),
            Some(500.0),
            2000.0,
        );
        assert_eq!(out.len(), 5);
        assert_eq!(out[0].canonical_flow, Some(5.0));
        assert!((out[1].weight_grams - 3.4).abs() < 1e-12);
        assert_eq!(out[4].canonical_flow, Some(0.3));
        assert!(samples[1].canonical_flow.is_none());
        assert_eq!(black_box(out.len()), 5);
    }
}
