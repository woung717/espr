use crate::{
    conditioning::{
        self, CanonicalFlowTracker, Conditioner, ConditioningDecision, ConditioningMode,
        IdleClassifier, StabilizedParams,
    },
    math::{self, Model, Sample},
    protocol::{self, Decoder, Frame},
};
use serde_json::{Value, json};
use std::collections::VecDeque;
const SHOT_LIMIT_MS: f64 = 300_000.0;
const POST_STOP_LIMIT_MS: f64 = 120_000.0;
const MAX_TARE_RETRIES: u8 = 3;
const ZERO_FLOW_HOLD_MS: f64 = 3000.0;
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum ScaleKind {
    Legacy,
    BlackMirror,
    Bookoo,
    Felicita,
}
impl ScaleKind {
    fn from_model(model: &str) -> Option<Self> {
        match model {
            "OLD_DOUBLE" => Some(Self::Legacy),
            "DOT" | "BASIC3" | "ESPRO" => Some(Self::BlackMirror),
            "BOOKOO_THEMIS_ULTRA" | "BOOKOO_THEMIS_MINI" => Some(Self::Bookoo),
            "FELICITA_ARC" | "FELICITA_PARALLEL" | "FELICITA_INCLINE" => Some(Self::Felicita),
            _ => None,
        }
    }
    fn queries_battery(self) -> bool {
        self == Self::BlackMirror
    }
    fn tare_is_protocol_acked(self) -> bool {
        self == Self::BlackMirror
    }
}

#[derive(Clone, PartialEq, Debug)]
enum Kind {
    MachineProbe,
    ScaleProbe,
    Tare,
    BeforeStart,
    Start,
    StartStatus,
    HeatStatus,
    Stop,
    StopStatus,
}
struct Command {
    id: u64,
    role: &'static str,
    kind: Kind,
    bytes: Vec<u8>,
    sent: Option<f64>,
    written: bool,
    reply: Option<(f64, Vec<u8>)>,
}
pub struct Control {
    pub config: Value,
    pub summary: Value,
    model: Model,
    trained: Option<Model>,
    samples: Vec<Sample>,
    brew_sample_start: usize,
    raw: Vec<Value>,
    events: Vec<Value>,
    machine_samples: Vec<Value>,
    packets: Vec<Value>,
    origin: f64,
    now: f64,
    last_received: f64,
    last_weight: f64,
    last_save: f64,
    last_publish: f64,
    zero: Option<(f64, f64)>,
    interval: Option<f64>,
    jitter: f64,
    machine_decoder: Decoder,
    scale_decoder: Decoder,
    bookoo_decoder: protocol::BookooDecoder,
    felicita_decoder: protocol::FelicitaDecoder,
    queue: VecDeque<Command>,
    pending: Option<Command>,
    next_id: u64,
    not_before: f64,
    stop_latched: bool,
    stop_attempts: u8,
    stop_first_sent: f64,
    stop_unconfirmed: bool,
    tare_completed_at: Option<f64>,
    tare_retries: u8,
    post_tare_check: bool,
    post_tare_previous: Option<f64>,
    retry_tare_after_pending: bool,
    start_transmitted: bool,
    idle_classifier: IdleClassifier,
    conditioning_decision: Option<ConditioningDecision>,
    conditioner: Conditioner,
    flow_tracker: Option<CanonicalFlowTracker>,
    canonical_flow_available: u64,
    canonical_flow_missing: u64,
    machine_probes: Vec<f64>,
    scale_probes: Vec<f64>,
    machine_idle_streak: u8,
    machine_running_seen: bool,
    start_deadline: f64,
    heat_poll_at: f64,
    extraction_due_at: Option<f64>,
    unit: String,
    sensor: String,
    scale_kind: ScaleKind,
    mode: u8,
    latency: Value,
    context: Value,
    context_time: f64,
    stop_deadline: f64,
    actions: Vec<Value>,
    dirty: bool,
}
impl Control {
    #[cfg(test)]
    pub fn new(config: Value, now: f64) -> Result<Self, String> {
        Self::new_with_conditioning(config, now, None)
    }
    pub(crate) fn new_with_conditioning(
        mut config: Value,
        now: f64,
        cached_conditioning: Option<ConditioningDecision>,
    ) -> Result<Self, String> {
        let target = math::num(&config, "targetGrams");
        let dose = math::num(&config, "doseGrams");
        if !(1.0..=200.0).contains(&target) || !(1.0..=40.0).contains(&dose) || !now.is_finite() {
            return Err("invalidSetting".into());
        }
        let mode = match config["mode"].as_str() {
            Some("hotExtraction") => 1,
            Some("onlyExtraction") => 2,
            _ => return Err("invalidSetting".into()),
        };
        if mode == 1
            && !config["machineContext"]["targetTemperatureC"]
                .as_f64()
                .is_some_and(|v| v.is_finite() && (1.0..=100.0).contains(&v))
        {
            return Err("invalidSetting".into());
        }
        let scale_kind = if ["PCM03", "PCM03S", "PCM03SPRO", "PCM03SMAX", "PCM03SMAXP"]
            .contains(&config["machineModel"].as_str().unwrap_or(""))
        {
            ScaleKind::from_model(config["scaleModel"].as_str().unwrap_or(""))
        } else {
            None
        };
        let Some(scale_kind) = scale_kind else {
            return Err("unsupportedModel".into());
        };
        let unit = config["unit"]
            .as_str()
            .unwrap_or(if scale_kind == ScaleKind::Legacy {
                "g"
            } else {
                ""
            })
            .to_string();
        if !["g", "oz"].contains(&unit.as_str()) {
            return Err("unknownUnit".into());
        }
        for key in [
            "id",
            "machineId",
            "scaleId",
            "machineToken",
            "scaleToken",
            "modelKey",
            "startedAt",
        ] {
            if config[key].as_str().is_none_or(str::is_empty) {
                return Err("invalidSetting".into());
            }
        }
        config.as_object_mut().unwrap().remove("latency");
        let model = Model::load(&config["model"]);
        let mut summary = config.clone();
        summary["phase"] = json!("measuring");
        summary["durationMs"] = json!(0);
        summary["extractionDurationMs"] = json!(0);
        summary["timingSource"] = json!(if mode == 1 {
            "temperatureTarget"
        } else {
            "brewCommand"
        });
        summary["weightGrams"] = json!(0);
        summary["controlFlow"] = Value::Null;
        summary["canonicalFlow"] = Value::Null;
        summary["canonicalFlowMean"] = Value::Null;
        summary["stopCanonicalFlow"] = Value::Null;
        summary["conditioning"] = conditioning::decision_diagnostics(None, None);
        summary["predictedFinalGrams"] = Value::Null;
        summary["stopConfirmed"] = json!(false);
        summary["learningApplied"] = json!(false);
        summary["sampleCount"] = json!(0);
        summary["model"] = json!(model);
        let context = if config["machineContext"].is_object() {
            config["machineContext"].clone()
        } else {
            json!({})
        };
        let fallback_mode =
            ConditioningMode::fallback_for_model(config["scaleModel"].as_str().unwrap_or(""));
        let sensor: String = config["sensor"].as_str().unwrap_or("total").into();
        let mut idle_classifier = IdleClassifier::new(fallback_mode);
        if let Some(decision) = cached_conditioning {
            idle_classifier.set_decision(decision);
        }
        let mut c = Self {
            sensor,
            config,
            summary,
            model,
            trained: None,
            samples: vec![],
            brew_sample_start: 0,
            raw: vec![],
            events: vec![],
            machine_samples: vec![],
            packets: vec![],
            origin: now,
            now,
            last_received: now,
            last_weight: 0.0,
            last_save: now,
            last_publish: f64::NEG_INFINITY,
            zero: None,
            interval: None,
            jitter: 0.0,
            machine_decoder: Decoder::default(),
            scale_decoder: Decoder::default(),
            bookoo_decoder: protocol::BookooDecoder::default(),
            felicita_decoder: protocol::FelicitaDecoder::default(),
            queue: VecDeque::new(),
            pending: None,
            next_id: 0,
            not_before: now + 180.0,
            stop_latched: false,
            stop_attempts: 0,
            stop_first_sent: 0.0,
            stop_unconfirmed: false,
            tare_completed_at: None,
            tare_retries: 0,
            post_tare_check: false,
            post_tare_previous: None,
            retry_tare_after_pending: false,
            start_transmitted: false,
            idle_classifier,
            conditioning_decision: None,
            conditioner: Conditioner::new(fallback_mode, StabilizedParams::default()),
            flow_tracker: None,
            canonical_flow_available: 0,
            canonical_flow_missing: 0,
            machine_probes: vec![],
            scale_probes: vec![],
            machine_idle_streak: 0,
            machine_running_seen: false,
            start_deadline: 0.0,
            extraction_due_at: None,
            heat_poll_at: 0.0,
            unit,
            scale_kind,
            mode,
            latency: json!({}),
            context: context.clone(),
            context_time: now - math::num(&context, "temperatureAgeMs"),
            stop_deadline: 0.0,
            actions: vec![],
            dirty: true,
        };
        c.event("rttMeasurementStarted");
        c.query(Kind::MachineProbe);
        c.update_conditioning_summary();
        Ok(c)
    }
    pub(crate) fn classified_conditioning_decision(&self) -> Option<ConditioningDecision> {
        self.idle_classifier
            .decision()
            .filter(|decision| decision.source == "idle")
            .cloned()
    }
    fn fallback_mode(&self) -> ConditioningMode {
        match self.scale_kind {
            ScaleKind::Bookoo => ConditioningMode::Stabilized,
            ScaleKind::Legacy | ScaleKind::BlackMirror | ScaleKind::Felicita => {
                ConditioningMode::Passthrough
            }
        }
    }
    fn update_conditioning_summary(&mut self) {
        let observed = self.idle_classifier.observed_metrics();
        let decision = self
            .conditioning_decision
            .as_ref()
            .or_else(|| self.idle_classifier.decision());
        let mut diagnostics = conditioning::decision_diagnostics(decision, observed.as_ref());
        diagnostics["locked"] = json!(self.conditioning_decision.is_some());
        let (median_interval_ms, tolerance_ms) = self
            .flow_tracker
            .as_ref()
            .map(|tracker| (tracker.median_interval_ms(), tracker.tolerance_ms()))
            .unwrap_or((None, None));
        diagnostics["flow"] = json!({
            "windowMs": conditioning::FLOW_WINDOW_MS,
            "medianIntervalMs": median_interval_ms,
            "toleranceMs": tolerance_ms,
            "availableCount": self.canonical_flow_available,
            "missingCount": self.canonical_flow_missing,
        });
        self.summary["conditioning"] = diagnostics;
    }
    fn observe_idle_weight(&mut self, weight: f64, received: f64) {
        if self.summary["extractionStartedAtMs"].is_number()
            || !matches!(
                self.phase(),
                "measuring" | "preparing" | "starting" | "heating"
            )
            || !weight.is_finite()
            || self.now - received > 1500.0
            || received > self.now + 50.0
        {
            return;
        }
        self.idle_classifier.observe(received - self.origin, weight);
        self.update_conditioning_summary();
    }
    fn check_post_tare_weight(&mut self, weight: f64) -> bool {
        if !self.post_tare_check {
            return true;
        }
        let changed = weight.abs() >= 1.0
            || self
                .post_tare_previous
                .is_some_and(|previous| (weight - previous).abs() >= 1.0);
        if changed {
            self.retry_after_weight_change();
            return false;
        }
        self.post_tare_previous = Some(weight);
        true
    }
    fn retry_after_weight_change(&mut self) {
        let retryable = !self.start_transmitted
            && matches!(self.phase(), "preparing" | "starting")
            && self.tare_retries < MAX_TARE_RETRIES;
        if !retryable {
            self.fault("initializationFailed");
            return;
        }
        self.queue.clear();
        self.post_tare_check = false;
        self.post_tare_previous = None;
        self.tare_completed_at = None;
        self.tare_retries += 1;
        self.event("initializationRetry");
        if self
            .pending
            .as_ref()
            .is_some_and(|p| p.role == "machine" && p.kind == Kind::BeforeStart)
        {
            // Keep the in-flight pre-start query owned until it finishes, then tare again without
            // enqueueing the machine Start command.
            self.retry_tare_after_pending = true;
            return;
        }
        self.pending = None;
        self.set_phase("preparing");
        self.not_before = self.not_before.max(self.now + 100.0);
        self.request_tare();
    }
    fn reset_conditioning_for_scale_change(&mut self) {
        let fallback = self.fallback_mode();
        self.idle_classifier = IdleClassifier::new(fallback);
        if self.summary["extractionStartedAtMs"].is_null() {
            self.conditioning_decision = None;
            self.conditioner = Conditioner::new(fallback, StabilizedParams::default());
            self.flow_tracker = None;
        }
        self.update_conditioning_summary();
    }
    fn begin_tare(&mut self) {
        // The stop RTT is unknown until this shot stops; query RTTs are distinct features.
        let median = |values: &[f64]| {
            let mut sorted = values.to_vec();
            sorted.sort_by(f64::total_cmp);
            sorted[2]
        };
        self.latency["machineStatusRttMs"] = json!(median(&self.machine_probes));
        if self.scale_kind.queries_battery() {
            self.latency["scaleQueryRttMs"] = json!(median(&self.scale_probes));
        }
        self.summary["preflightRtt"] = json!({
            "statistic":"median", "machineSamplesMs":self.machine_probes,
            "scaleSamplesMs":self.scale_probes, "scaleQuerySupported":self.scale_kind.queries_battery(),
            "machineStatusRttMs":self.latency["machineStatusRttMs"],
            "scaleQueryRttMs":self.latency["scaleQueryRttMs"]
        });
        self.event("rttMeasurementCompleted");
        self.set_phase("preparing");
        self.tare_retries = 0;
        self.request_tare();
    }
    fn request_tare(&mut self) {
        self.tare_completed_at = None;
        self.post_tare_check = false;
        self.post_tare_previous = None;
        self.event("tareRequested");
        let bytes = match self.scale_kind {
            ScaleKind::Legacy => vec![0],
            ScaleKind::BlackMirror => protocol::scale(3, 0xd, &[0, 0]),
            ScaleKind::Bookoo => protocol::bookoo_command(0x01, 0, 0),
            ScaleKind::Felicita => protocol::felicita_command(0x54),
        };
        self.enqueue("scale", Kind::Tare, bytes);
    }
    fn retry_tare(&mut self) {
        if self.tare_retries >= MAX_TARE_RETRIES {
            self.fault("tareFailed");
            return;
        }
        self.tare_retries += 1;
        self.event("tareZeroRetry");
        self.not_before = self.not_before.max(self.now + 100.0);
        self.request_tare();
    }
    fn probe_scale(&mut self) {
        self.enqueue("scale", Kind::ScaleProbe, protocol::scale(2, 5, &[]));
    }
    pub fn active(&self) -> bool {
        !matches!(self.phase(), "completed" | "fault")
    }
    fn phase(&self) -> &str {
        self.summary["phase"].as_str().unwrap_or("fault")
    }
    fn event(&mut self, name: &str) {
        self.events
            .push(json!({"elapsedMs":self.now-self.origin,"type":name}));
    }
    fn set_phase(&mut self, phase: &str) {
        self.summary["phase"] = json!(phase);
        self.dirty = true;
    }
    fn enqueue(&mut self, role: &'static str, kind: Kind, bytes: Vec<u8>) {
        self.next_id += 1;
        self.queue.push_back(Command {
            id: self.next_id,
            role,
            kind,
            bytes,
            sent: None,
            written: false,
            reply: None,
        });
    }
    fn query(&mut self, kind: Kind) {
        self.enqueue("machine", kind, protocol::machine(0, &[]));
    }
    fn mark_extraction_start(&mut self, received: f64) {
        if self.stop_latched || self.summary["extractionStartedAtMs"].is_number() {
            return;
        }
        self.summary["extractionStartedAtMs"] = json!(received - self.origin);
        self.summary["extractionDurationMs"] = json!((self.now - received).max(0.0));
        self.summary["flowStartedAtMs"] = Value::Null;
        self.brew_sample_start = self.samples.len();
        self.machine_idle_streak = 0;
        self.machine_running_seen = false;
        self.post_tare_check = false;
        self.post_tare_previous = None;
        self.retry_tare_after_pending = false;
        let decision = self.idle_classifier.effective_decision();
        self.conditioner = Conditioner::new(decision.mode, decision.params.unwrap_or_default());
        self.flow_tracker = Some(CanonicalFlowTracker::new(received - self.origin));
        self.canonical_flow_available = 0;
        self.canonical_flow_missing = 0;
        self.conditioning_decision = Some(decision);
        self.update_conditioning_summary();
    }
    fn observe_heating(&mut self, data: &[u8], received: f64) {
        if self.phase() != "heating" || self.stop_latched || data.len() < 6 || data[5] != 0 {
            return;
        }
        if data[4] == 1
            && data[3] as f64 >= math::num(&self.config["machineContext"], "targetTemperatureC")
            && self.extraction_due_at.is_none()
        {
            self.extraction_due_at = Some(received + 2000.0);
            self.event("temperatureTargetReached");
        }
    }
    fn advance_heated_start(&mut self, observed: f64) {
        if self.phase() == "heating"
            && !self.stop_latched
            && let Some(due) = self.extraction_due_at
            && observed >= due
        {
            self.mark_extraction_start(due);
            // Heating was only confirmed after a running machine status; keep the standby
            // tracker armed across the transition instead of waiting for another running frame.
            self.machine_running_seen = true;
            self.machine_idle_streak = 0;
            self.event("temperatureTargetDelayElapsed:extractionAssumed");
            self.set_phase("extracting");
        }
    }
    pub fn stop(&mut self, reason: &str) {
        if !self.active() {
            if reason == "storageFailed" && self.phase() != "fault" {
                self.fault(reason)
            }
            return;
        }
        if matches!(self.phase(), "measuring" | "preparing") {
            self.queue.clear();
            self.pending = None;
            self.fault(reason);
            return;
        }
        if self.stop_latched {
            if reason != "target" && reason != "manual" {
                self.summary["reason"] = json!(reason);
                if self.phase() == "settling" {
                    self.fault(reason)
                }
            }
            return;
        }
        self.retry_tare_after_pending = false;
        self.stop_latched = true;
        self.stop_attempts = 0;
        self.summary["reason"] = json!(reason);
        self.snapshot_stop_decision();
        self.set_phase("stopping");
        self.event(&format!("stopRequested:{reason}"));
        self.queue.clear();
        self.stop_deadline = self.now + 8000.0;
        // Keep an already transmitted GATT operation owned until completion. Drop only unsent work.
        self.enqueue("machine", Kind::Stop, protocol::machine(2, &[self.mode, 0]));
    }
    fn snapshot_stop_decision(&mut self) {
        self.summary["stopElapsedMs"] = json!(self.now - self.origin);
        self.summary["stopWeightGrams"] = self.summary["weightGrams"].clone();
        self.summary["stopFlow"] = self.summary["controlFlow"].clone();
        self.summary["stopDecisionFlow"] = self.summary["decisionFlow"].clone();
        self.summary["stopCanonicalFlow"] = self.summary["canonicalFlow"].clone();
        self.summary["stopFeatures"] = self.summary["predictionFeatures"].clone();
        self.summary["decisionLatency"] = self.latency.clone();
        self.summary["decisionMachineContext"] = self.context.clone();
    }
    // The machine reported standby during extraction twice in a row. Latch the stop at that
    // moment without another mutation: the pump is already idle, so the state report itself is
    // the confirmation and a Stop command would be redundant. A stop during heating has not
    // produced an extraction to stabilize, so it faults immediately and releases the session.
    fn machine_stopped(&mut self) {
        if self.stop_latched {
            return;
        }
        if self.phase() == "heating" {
            self.summary["reason"] = json!("machineStopped");
            self.snapshot_stop_decision();
            self.summary["stopConfirmed"] = json!(true);
            self.event("stopRequested:machineStopped");
            self.event("stopConfirmed");
            self.fault("machineStopped");
            return;
        }
        if self.phase() != "extracting" {
            return;
        }
        self.stop_latched = true;
        self.stop_attempts = 0;
        self.summary["reason"] = json!("machineStopped");
        self.snapshot_stop_decision();
        self.summary["stopConfirmed"] = json!(true);
        self.set_phase("settling");
        self.event("stopRequested:machineStopped");
        self.event("stopConfirmed");
        self.queue.clear();
        self.zero = None;
    }
    fn retry_stop(&mut self) {
        if self.stop_unconfirmed {
            return;
        }
        let Some((id, role, bytes)) = self
            .pending
            .as_ref()
            .filter(|p| p.kind == Kind::Stop && p.written && p.reply.is_none())
            .map(|p| (p.id, p.role, p.bytes.clone()))
        else {
            return;
        };
        if self.stop_attempts >= 3 {
            return;
        }
        self.stop_attempts += 1;
        let attempt = self.stop_attempts;
        let pending = self.pending.as_mut().unwrap();
        pending.sent = Some(self.now);
        pending.written = false;
        self.events.push(json!({
            "elapsedMs":self.now-self.origin,
            "type":"stopRetry",
            "attempt":attempt
        }));
        self.actions
            .push(json!({"id":id,"role":role,"bytes":bytes}));
    }
    fn latch_stop_unconfirmed(&mut self) {
        if self.stop_unconfirmed || !self.stop_latched {
            return;
        }
        let reason = self.summary["reason"]
            .as_str()
            .unwrap_or("stopUnconfirmed")
            .to_string();
        if !matches!(reason.as_str(), "target" | "manual") {
            self.fault(&reason);
            return;
        }
        self.stop_unconfirmed = true;
        self.summary["reason"] = json!("stopUnconfirmed");
        self.summary["stopConfirmed"] = json!(false);
        self.summary["learningApplied"] = json!(false);
        self.trained = None;
        self.queue.clear();
        self.event("stopUnconfirmed");
        if self.phase() == "stopping" {
            self.set_phase("settling");
        }
    }
    fn fault(&mut self, reason: &str) {
        self.summary["reason"] = json!(reason);
        self.summary["learningApplied"] = json!(false);
        self.post_tare_check = false;
        self.post_tare_previous = None;
        self.retry_tare_after_pending = false;
        self.trained = None;
        self.set_phase("fault");
        self.event(&format!("fault:{reason}"));
        self.queue.clear();
        self.pending = None;
    }
    fn start_after_tare(&mut self, weight: f64) {
        if self.phase() == "preparing" {
            self.event("zeroConfirmed");
            self.post_tare_check = true;
            self.post_tare_previous = Some(weight);
            self.tare_completed_at = None;
            self.set_phase("starting");
            self.last_received = self.now;
            self.query(Kind::BeforeStart)
        }
    }
    fn finish_command(&mut self) {
        if !self
            .pending
            .as_ref()
            .is_some_and(|p| p.written && p.reply.is_some())
        {
            return;
        }
        let p = self.pending.take().unwrap();
        let (reply_time, data) = p.reply.unwrap();
        let rtt = reply_time - p.sent.unwrap();
        self.not_before =
            self.now.max(reply_time) + if p.role == "machine" { 180.0 } else { 100.0 };
        self.events.push(json!({"elapsedMs":reply_time-self.origin,"type":"commandResponse","deviceId":self.config[if p.role=="machine"{"machineId"}else{"scaleId"}],"command":format!("{:?}",p.kind),"rttMs":rtt}));
        match p.kind {
            Kind::MachineProbe => {
                if data.len() < 6 || data[5] != 0 || ![0, 2, 4, 6].contains(&data[4]) || rtt < 0.0 {
                    self.fault("preflightFailed");
                } else {
                    self.machine_probes.push(rtt);
                    if self.machine_probes.len() < 5 {
                        self.query(Kind::MachineProbe);
                    } else if self.scale_kind.queries_battery() {
                        self.probe_scale();
                    } else {
                        self.begin_tare();
                    }
                }
            }
            Kind::ScaleProbe => {
                if data.len() < 2 || data[1] > 100 || rtt < 0.0 {
                    self.fault("preflightFailed");
                } else {
                    self.scale_probes.push(rtt);
                    if self.scale_probes.len() < 5 {
                        self.probe_scale();
                    } else {
                        self.begin_tare();
                    }
                }
            }
            Kind::Tare => {
                if self.scale_kind.tare_is_protocol_acked() && data.first() != Some(&1) {
                    self.fault("tareFailed")
                } else {
                    self.event("tareCompleted");
                    self.tare_completed_at = Some(self.now);
                    self.post_tare_check = true;
                    self.post_tare_previous = None;
                }
            }
            Kind::BeforeStart => {
                if self.retry_tare_after_pending {
                    self.retry_tare_after_pending = false;
                    self.set_phase("preparing");
                    self.not_before = self.not_before.max(self.now + 100.0);
                    self.request_tare();
                } else if data.len() < 6 || data[5] != 0 || ![0, 2, 4, 6].contains(&data[4]) {
                    self.fault("startFailed")
                } else if !self.stop_latched {
                    self.enqueue(
                        "machine",
                        Kind::Start,
                        protocol::machine(2, &[self.mode, 1]),
                    );
                }
            }
            Kind::Start => {
                self.latency["machineStartRttMs"] = json!(rtt);
                if data.first() != Some(&1) {
                    self.stop("startFailed")
                } else if !self.stop_latched {
                    self.query(Kind::StartStatus)
                }
            }
            Kind::StartStatus => {
                if data.len() >= 6
                    && data[5] == 0
                    && (if self.mode == 1 {
                        data[4] == 1
                    } else {
                        data[4] == 3
                    })
                {
                    if !self.stop_latched {
                        // The status reply itself confirmed a running machine state, so standby
                        // reports can be tracked immediately in either mode.
                        self.machine_running_seen = true;
                        self.machine_idle_streak = 0;
                        if self.mode == 1 {
                            self.set_phase("heating");
                            self.event("heatingConfirmed");
                            self.heat_poll_at = self.now + 1000.0;
                            self.observe_heating(&data, reply_time);
                        } else {
                            self.set_phase("extracting");
                            self.event("startConfirmed")
                        }
                    }
                } else if !self.stop_latched {
                    if self.now < self.start_deadline && data.len() >= 6 && data[5] == 0 {
                        self.query(Kind::StartStatus);
                    } else {
                        self.stop("startFailed");
                    }
                }
            }
            Kind::HeatStatus => {
                self.observe_heating(&data, reply_time);
                self.heat_poll_at = self.now + 1000.0;
            }
            Kind::Stop => {
                let stop_rtt = if self.stop_first_sent > 0.0 {
                    reply_time - self.stop_first_sent
                } else {
                    rtt
                };
                self.latency["machineStopRttMs"] = json!(stop_rtt.max(0.0));
                self.query(Kind::StopStatus)
            }
            Kind::StopStatus => {
                if self.stop_unconfirmed {
                    self.event("lateStopStatus");
                } else if data.len() >= 6 && data[5] == 0 && [0, 2, 4, 6].contains(&data[4]) {
                    self.summary["stopConfirmed"] = json!(true);
                    self.event("stopConfirmed");
                    let reason = self.summary["reason"]
                        .as_str()
                        .unwrap_or("target")
                        .to_string();
                    if ["target", "manual"].contains(&reason.as_str()) {
                        self.set_phase("settling");
                        self.zero = None
                    } else {
                        self.fault(&reason)
                    }
                } else if self.now < self.stop_deadline {
                    self.query(Kind::StopStatus)
                } else {
                    self.latch_stop_unconfirmed();
                }
            }
        }
    }
    pub fn written(&mut self, id: u64, error: bool) {
        if self.pending.as_ref().is_none_or(|p| p.id != id) {
            return;
        }
        if error {
            self.pending = None;
            if self.retry_tare_after_pending {
                self.retry_tare_after_pending = false;
                self.set_phase("preparing");
                self.not_before = self.not_before.max(self.now + 100.0);
                self.request_tare();
                return;
            }
            if self.stop_latched {
                self.latch_stop_unconfirmed()
            } else if self.phase() == "measuring" {
                self.fault("preflightFailed")
            } else if self.phase() == "preparing" {
                self.fault("tareFailed")
            } else {
                self.stop("startFailed")
            }
            return;
        }
        let p = self.pending.as_mut().unwrap();
        p.written = true;
        if !self.scale_kind.tare_is_protocol_acked() && p.kind == Kind::Tare {
            p.reply = Some((self.now, vec![1]));
        }
        self.event("gattWriteCompleted");
        self.finish_command();
    }
    pub fn data(&mut self, role: &str, bytes: &[u8], received: f64) {
        if !self.active() {
            return;
        }
        self.packets.push(json!({"role":role,"receivedMonotonicMs":received,"processedMonotonicMs":self.now,"bytes":bytes}));
        if role == "scale" {
            match self.scale_kind {
                ScaleKind::Legacy => {
                    if let Some((w, q, over)) =
                        protocol::measurement(bytes, true, &self.unit, &self.sensor)
                    {
                        self.weight(w, q, over, received)
                    }
                }
                ScaleKind::BlackMirror => {
                    for frame in self.scale_decoder.push(bytes, false, received) {
                        if !self.active() {
                            break;
                        }
                        self.frame(role, frame, received)
                    }
                }
                ScaleKind::Bookoo => {
                    for frame in self.bookoo_decoder.push(bytes) {
                        if !self.active() {
                            break;
                        }
                        if let Some((w, q)) = protocol::bookoo_measurement(&frame) {
                            self.weight(w, q, false, received)
                        }
                    }
                }
                ScaleKind::Felicita => {
                    for frame in self.felicita_decoder.push(bytes) {
                        if !self.active() {
                            break;
                        }
                        if let Some((w, q)) = protocol::felicita_measurement(&frame) {
                            self.weight(w, q, false, received)
                        }
                    }
                }
            }
            return;
        }
        for frame in self.machine_decoder.push(bytes, true, received) {
            if !self.active() {
                break;
            }
            self.frame(role, frame, received)
        }
    }
    fn frame(&mut self, role: &str, frame: Frame, received: f64) {
        if role == "machine" && frame.code == 0 && frame.payload.len() >= 6 {
            self.context["temperatureC"] = json!(frame.payload[3]);
            self.context_time = received;
            self.machine_samples.push(json!({"elapsedMs":received-self.origin,"stateCode":frame.payload[4],"errorCode":frame.payload[5],"temperatureC":frame.payload[3]}));
            if frame.payload[5] != 0 {
                if self.phase() == "measuring" {
                    self.fault("preflightFailed");
                } else {
                    self.stop("invalidSample");
                }
            }
            if matches!(self.phase(), "heating" | "extracting") && !self.stop_latched {
                let state = frame.payload[4];
                if [1u8, 3, 5].contains(&state) {
                    self.machine_idle_streak = 0;
                    self.machine_running_seen = true;
                } else if [0u8, 2, 4, 6].contains(&state) && self.machine_running_seen {
                    self.machine_idle_streak += 1;
                    if self.machine_idle_streak >= 2 {
                        self.machine_stopped();
                    }
                }
            }
            self.observe_heating(&frame.payload, received);
        }
        if role == "scale" && frame.code == 6 && frame.op != 3 {
            let next_unit = match frame.payload.first() {
                Some(0) => "g",
                Some(1) => "oz",
                _ => {
                    self.stop("invalidSample");
                    return;
                }
            };
            if next_unit != self.unit {
                self.unit = next_unit.into();
                self.reset_conditioning_for_scale_change();
            }
        }
        if role == "scale" && frame.code == 1 && frame.op != 3 {
            if let Some((w, q, over)) =
                protocol::measurement(&frame.payload, false, &self.unit, &self.sensor)
            {
                self.weight(w, q, over, received)
            } else {
                self.stop("invalidSample")
            }
        }
        if let Some(p) = self.pending.as_mut() {
            let matched = if role == "machine" {
                p.role == role
                    && frame.code
                        == if matches!(p.kind, Kind::Start | Kind::Stop) {
                            2
                        } else {
                            0
                        }
            } else {
                p.role == role
                    && match p.kind {
                        Kind::Tare => frame.op == 3 && frame.code == 0xd,
                        Kind::ScaleProbe => frame.op == 2 && frame.code == 5,
                        _ => false,
                    }
            };
            if matched && p.reply.is_none() {
                p.reply = Some((received, frame.payload));
                self.finish_command()
            }
        }
    }
    fn weight(&mut self, w: f64, q: Option<f64>, over: bool, received: f64) {
        self.advance_heated_start(received);
        self.raw.push(json!({"receivedMonotonicMs":received,"processedMonotonicMs":self.now,"weightGrams":w,"reportedFlow":q,"overload":over}));
        if w.is_finite() && !over && received.is_finite() {
            self.observe_idle_weight(w, received);
        }
        if self.phase() == "measuring" {
            return;
        }
        if self.phase() == "preparing" {
            if self
                .tare_completed_at
                .is_some_and(|completed| received > completed)
                && received <= self.now
                && self.now - received <= 1500.0
            {
                if !over && w.is_finite() {
                    if !self.check_post_tare_weight(w) {
                        return;
                    }
                    if w.abs() <= 0.2 {
                        self.start_after_tare(w);
                    } else {
                        self.retry_tare();
                    }
                } else {
                    self.retry_tare();
                }
            }
            return;
        }
        if received <= self.last_received && !self.samples.is_empty() {
            return;
        }
        if !received.is_finite()
            || self.now - received > 1500.0
            || received > self.now + 50.0
            || (!self.samples.is_empty() && received - self.last_received > 1500.0)
        {
            self.stop("staleScale");
            return;
        }
        if over || !w.is_finite() || q.is_some_and(|v| !v.is_finite()) {
            self.stop("invalidSample");
            return;
        }
        let extraction_started = self.summary["extractionStartedAtMs"].as_f64();
        if extraction_started.is_none() {
            if !self.check_post_tare_weight(w) {
                return;
            }
            self.last_received = received;
            self.last_weight = w;
            return;
        }
        let weight_deci = self.conditioner.push_grams(w);
        let conditioned = conditioning::deci_to_grams(weight_deci);
        let w = conditioned;
        if w < -0.5 || (!self.samples.is_empty() && w < self.last_weight - 1.0) {
            self.stop("cupMoved");
            return;
        }
        // Discrete weight refreshes and excessive flow affect training eligibility only.
        if !self.samples.is_empty()
            && (w - self.last_weight) / ((received - self.last_received) / 1000.0).max(0.3) > 15.0
        {
            self.exclude_learning("weightJump");
        }
        if !self.samples.is_empty() {
            let dt = received - self.last_received;
            self.jitter = self
                .interval
                .map(|i| 0.8 * self.jitter + 0.2 * (dt - i).abs())
                .unwrap_or(0.0);
            self.interval = Some(self.interval.map(|i| 0.8 * i + 0.2 * dt).unwrap_or(dt));
        }
        self.last_received = received;
        self.last_weight = w;
        let t = received - self.origin;
        if self.summary["extractionStartedAtMs"]
            .as_f64()
            .is_some_and(|start| t < start)
        {
            return;
        }
        let canonical_deci = self
            .flow_tracker
            .as_mut()
            .and_then(|tracker| tracker.push(t, weight_deci));
        let canonical_flow = canonical_deci.map(|deci| deci as f64 / 10.0);
        match canonical_flow {
            Some(_) => self.canonical_flow_available += 1,
            None => self.canonical_flow_missing += 1,
        }
        let control_flow = math::flow(&self.samples[self.brew_sample_start..], t, w);
        if canonical_flow.is_some_and(|v| v > 15.0) {
            self.exclude_learning("excessFlow");
        }
        // Legacy diagnostics retain the former reported-flow and regression-flow values. Model
        // inputs, target prediction, settling and UI consumers use canonical flow instead.
        let reported_flow = math::reported_flow_mean(&self.samples[self.brew_sample_start..], t, q);
        let decision_flow = reported_flow.or(control_flow).map(|v| v.max(0.0));
        let canonical_flow_mean =
            math::canonical_flow_mean(&self.samples[self.brew_sample_start..], t, canonical_flow);
        self.latency["scaleIntervalMs"] = json!(self.interval);
        self.latency["scaleJitterMs"] = json!(self.jitter);
        self.latency["observedAgeMs"] = json!((self.now - received).max(0.0));
        self.context["temperatureAgeMs"] = json!((self.now - self.context_time).max(0.0));
        if self.summary["extractionStartedAtMs"].is_number()
            && self.summary["flowStartedAtMs"].is_null()
        {
            let mut pts: Vec<_> = self.samples[self.brew_sample_start..]
                .iter()
                .map(|p| (p.elapsed_ms, p.weight_grams))
                .collect();
            pts.push((t, w));
            if let Some(start) = math::onset(&pts) {
                self.summary["flowStartedAtMs"] = json!(start.0);
                self.event("sustainedOutflowDetected")
            }
        }
        let features = if self.summary["flowStartedAtMs"].is_number() {
            Some(math::features(
                &self.samples[self.brew_sample_start..],
                t,
                w,
                canonical_flow,
                math::num(&self.config, "doseGrams"),
                (&self.config["preinfusion"], &self.context),
            ))
        } else {
            None
        };
        let predicted = features.as_ref().map(|x| w + self.model.predict(x));
        self.samples.push(Sample {
            elapsed_ms: t,
            weight_grams: w,
            reported_flow: q,
            control_flow,
            canonical_flow,
            predicted_final_grams: predicted,
            latency: self.latency.clone(),
            machine_context: self.context.clone(),
        });
        self.summary["durationMs"] = json!(t);
        self.summary["extractionDurationMs"] = json!(
            self.summary["extractionStartedAtMs"]
                .as_f64()
                .map(|start| (t - start).max(0.0))
                .unwrap_or(0.0)
        );
        self.summary["weightGrams"] = json!(w);
        self.summary["controlFlow"] = json!(control_flow);
        self.summary["decisionFlow"] = json!(decision_flow);
        self.summary["canonicalFlow"] = json!(canonical_flow);
        self.summary["canonicalFlowMean"] = json!(canonical_flow_mean);
        self.update_conditioning_summary();
        // The result card shows this prediction. Keep the decision-time value once the stop is
        // latched; settling samples still update the live weight and duration, but must not replace
        // the decision that stopped the shot.
        if !self.stop_latched {
            self.summary["reportedFlowMean"] = json!(reported_flow);
            self.summary["predictedFinalGrams"] = json!(predicted);
            self.summary["predictionFeatures"] = json!(features);
        }
        self.summary["sampleCount"] = json!(self.samples.len());
        let target = math::num(&self.config, "targetGrams");
        if !self.stop_latched
            && self.summary["extractionStartedAtMs"].is_number()
            && (w >= target
                || (w >= 0.3
                    && canonical_flow.unwrap_or(0.0) >= 0.1
                    && predicted.is_some_and(|p| p >= target)))
        {
            self.stop("target")
        }
        if self.stop_latched
            && matches!(self.phase(), "stopping" | "settling")
            && (self.stop_unconfirmed
                || matches!(
                    self.summary["reason"].as_str(),
                    Some("target" | "manual" | "machineStopped")
                ))
        {
            let zero = canonical_flow == Some(0.0);
            if !zero || self.zero.is_some_and(|(_, zw)| (w - zw).abs() >= 0.05) {
                self.zero = None
            } else {
                self.zero.get_or_insert((received, w));
            }
            if self
                .zero
                .is_some_and(|(since, _)| received - since >= ZERO_FLOW_HOLD_MS)
            {
                if self.summary["stopConfirmed"] != true {
                    self.latch_stop_unconfirmed();
                }
                self.finish()
            }
        }
    }
    fn exclude_learning(&mut self, reason: &str) {
        if self.summary["learningExclusionReason"].is_null() {
            self.summary["learningExclusionReason"] = json!(reason);
            self.event(&format!("learningExcluded:{reason}"));
        }
    }
    fn finish(&mut self) {
        if self.stop_unconfirmed {
            self.summary["reason"] = json!("stopUnconfirmed");
            self.summary["stopConfirmed"] = json!(false);
            self.summary["learningApplied"] = json!(false);
            self.trained = None;
        }
        self.set_phase("completed");
        let w = math::num(&self.summary, "weightGrams");
        let error = w - math::num(&self.config, "targetGrams");
        self.summary["finalGrams"] = json!(w);
        self.summary["errorGrams"] = json!(error);
        self.event("zeroFlowHeld3000ms");
        if !self.stop_unconfirmed
            && let Some((features, residual)) = crate::history::training_example(&self.summary)
        {
            let model = self.model.learn(&features, residual);
            self.summary["learningApplied"] = json!(true);
            self.summary["nextLearnedShots"] = json!(model.learned_shots);
            self.trained = Some(model);
        }
    }

    pub fn tick(&mut self) {
        if !self.active() {
            return;
        }
        if self.phase() == "measuring" && self.now - self.origin > 25000.0 {
            self.fault("preflightFailed");
            return;
        }
        if self.phase() == "preparing"
            && self
                .tare_completed_at
                .is_some_and(|completed| self.now - completed > 5000.0)
        {
            self.retry_tare();
        }
        if !matches!(self.phase(), "measuring" | "preparing")
            && self.now - self.last_received > 1500.0
        {
            self.stop("staleScale")
        }
        if self.now - self.origin > SHOT_LIMIT_MS
            || self.summary["stopElapsedMs"]
                .as_f64()
                .is_some_and(|t| self.now - self.origin - t > POST_STOP_LIMIT_MS)
        {
            self.stop("timeLimit")
        }
        if !self.stop_unconfirmed
            && self.stop_attempts < 3
            && self.pending.as_ref().is_some_and(|p| {
                p.kind == Kind::Stop
                    && p.written
                    && p.reply.is_none()
                    && p.sent.is_some_and(|t| self.now - t >= 180.0)
            })
        {
            self.retry_stop();
        }
        if self
            .pending
            .as_ref()
            .is_some_and(|p| p.sent.is_some_and(|t| self.now - t > 2000.0))
        {
            let p = self.pending.take().unwrap();
            if p.kind == Kind::Stop && p.written && !self.stop_unconfirmed {
                self.event("stopReceiptMissing");
                self.not_before = self.now + 180.0;
                self.query(Kind::StopStatus)
            } else if self.stop_latched {
                if !p.written {
                    self.latch_stop_unconfirmed()
                } else if !self.stop_unconfirmed {
                    self.not_before = self.now + 180.0;
                    if p.kind == Kind::StopStatus {
                        self.query(Kind::StopStatus);
                    }
                }
            } else if self.phase() == "measuring" {
                self.fault("preflightFailed")
            } else if self.phase() == "preparing" {
                self.fault("tareFailed")
            } else {
                self.stop("startFailed")
            }
        }
        if self.stop_latched && self.phase() == "stopping" && self.now > self.stop_deadline {
            self.latch_stop_unconfirmed()
        }
        self.advance_heated_start(self.now);
        if self.phase() == "heating"
            && self.pending.is_none()
            && self.queue.is_empty()
            && self.now >= self.heat_poll_at
        {
            self.query(Kind::HeatStatus);
        }
        if self.pending.is_none()
            && self.now >= self.not_before
            && self.active()
            && let Some(mut p) = self.queue.pop_front()
        {
            p.sent = Some(self.now);
            if p.kind == Kind::Stop {
                self.stop_attempts += 1;
                if self.stop_first_sent == 0.0 {
                    self.stop_first_sent = self.now;
                }
            }
            if p.kind == Kind::Start {
                self.start_transmitted = true;
                self.start_deadline = self.now + 5000.0;
                if self.mode == 2 {
                    self.mark_extraction_start(self.now);
                    self.event("brewCommandTransmitted");
                }
            }
            self.events.push(json!({"elapsedMs":self.now-self.origin,"type":"commandTransmitted","command":format!("{:?}",p.kind),"deviceId":self.config[if p.role=="machine"{"machineId"}else{"scaleId"}]}));
            self.actions
                .push(json!({"id":p.id,"role":p.role,"bytes":p.bytes}));
            self.pending = Some(p)
        }
    }
    pub fn record(&self) -> Value {
        json!({"summary":self.summary,"samples":self.samples,"rawSamples":self.raw,"machineSamples":self.machine_samples,"events":self.events,"nativePackets":self.packets,"trainedModel":self.trained,"latency":self.latency,"backend":"rust"})
    }
    pub fn apply(&mut self, input: &Value) -> Value {
        let now = math::num(input, "nowMs");
        if now.is_finite() && now >= self.now {
            self.now = now
        } else {
            return json!({"error":"invalidClock"});
        }
        match input["op"].as_str().unwrap_or("tick") {
            "data" => {
                let b: Vec<u8> = input["bytes"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.as_u64().filter(|b| *b <= 255).map(|b| b as u8))
                    .collect();
                self.data(
                    input["role"].as_str().unwrap_or(""),
                    &b,
                    input["receivedMs"].as_f64().unwrap_or(now),
                );
            }
            "written" => self.written(
                input["id"].as_u64().unwrap_or(0),
                input["error"].as_bool().unwrap_or(false),
            ),
            "stop" => self.stop(input["reason"].as_str().unwrap_or("manual")),
            "disconnected" if self.active() => {
                if matches!(self.phase(), "measuring" | "preparing") {
                    self.fault("connectionLost")
                } else if input["role"] == "machine" {
                    if self.stop_latched && self.summary["stopConfirmed"] != true {
                        self.latch_stop_unconfirmed()
                    } else if !self.stop_latched {
                        self.fault("connectionLost")
                    }
                } else {
                    self.stop("connectionLost")
                }
            }
            "record" => return json!({"record":self.record()}),
            _ => {}
        }
        self.tick();
        let publish = self.dirty || self.now - self.last_publish >= 250.0;
        let save = self.dirty || self.now - self.last_save >= 1000.0;
        let mut out = json!({"active":self.active(),"actions":std::mem::take(&mut self.actions)});
        if publish {
            self.last_publish = self.now;
            out["state"] = self.summary.clone();
            out["samples"] = json!(self.samples)
        }
        if save {
            self.last_save = self.now;
            out["record"] = self.record();
            out["retainHistory"] = json!(crate::history::retain_history(&self.summary));
        }
        self.dirty = false;
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn config() -> Value {
        json!({"id":"shot","startedAt":"2026-11-14T00:00:00Z","machineId":"machine","scaleId":"scale","machineToken":"m1","scaleToken":"s1","modelKey":"pair","machineModel":"PCM03","scaleModel":"BASIC3","unit":"g","mode":"onlyExtraction","doseGrams":18,"targetGrams":20})
    }
    fn new() -> Control {
        Control::new(config(), 0.0).unwrap()
    }
    fn at(c: &mut Control, now: f64) -> Value {
        c.apply(&json!({"op":"tick","nowMs":now}))
    }
    fn send_next(c: &mut Control) {
        at(c, c.now.max(c.not_before));
        assert!(c.pending.is_some());
    }
    fn reply(c: &mut Control, role: &str, code: u8, payload: &[u8], now: f64) {
        let bytes = if role == "machine" {
            let mut b = protocol::machine(code, payload);
            b[0] = 126;
            b[3] = 0;
            b[3] = b.iter().fold(0u8, |s, v| s.wrapping_add(*v));
            b
        } else {
            protocol::scale(if code == 5 { 2 } else { 3 }, code, payload)
        };
        c.apply(&json!({"op":"data","role":role,"bytes":bytes,"receivedMs":now,"nowMs":now}));
    }
    fn complete(c: &mut Control, rtt: f64, code: u8, payload: &[u8]) {
        let p = c.pending.as_ref().unwrap();
        let id = p.id;
        let role = p.role;
        let now = p.sent.unwrap() + rtt;
        c.apply(&json!({"op":"written","id":id,"nowMs":now}));
        reply(c, role, code, payload, now);
    }
    fn preflight(c: &mut Control) {
        for rtt in [40.0, 42.0, 43.0, 45.0, 180.0] {
            send_next(c);
            complete(c, rtt, 0, &[0, 90, 0, 90, 0, 0]);
        }
        if c.scale_kind.queries_battery() {
            for rtt in [20.0, 22.0, 24.0, 26.0, 190.0] {
                send_next(c);
                complete(c, rtt, 5, &[0, 90]);
            }
        }
        assert_eq!(c.phase(), "preparing");
    }
    fn startup(c: &mut Control) {
        preflight(c);
        send_next(c);
        complete(c, 30.0, 13, &[1]);
        c.now += 20.0;
        c.weight(0.0, Some(0.0), false, c.now);
        send_next(c);
        complete(c, 30.0, 0, &[0, 90, 0, 90, 0, 0]);
        send_next(c);
        complete(c, 30.0, 2, &[1]);
        send_next(c);
        complete(c, 30.0, 0, &[0, 90, 0, 90, 3, 0]);
        assert_eq!(c.phase(), "extracting");
    }
    fn heating() -> Control {
        let mut value = config();
        value["mode"] = json!("hotExtraction");
        value["machineContext"] = json!({"targetTemperatureC":92});
        let mut c = Control::new(value, 0.0).unwrap();
        preflight(&mut c);
        send_next(&mut c);
        complete(&mut c, 30.0, 13, &[1]);
        c.now += 20.0;
        c.weight(0.0, Some(0.0), false, c.now);
        send_next(&mut c);
        complete(&mut c, 30.0, 0, &[0, 90, 0, 85, 0, 0]);
        send_next(&mut c);
        assert_eq!(
            c.pending.as_ref().unwrap().bytes,
            protocol::machine(2, &[1, 1])
        );
        complete(&mut c, 30.0, 2, &[1]);
        send_next(&mut c);
        complete(&mut c, 30.0, 0, &[0, 90, 0, 85, 1, 0]);
        assert_eq!(c.phase(), "heating");
        c
    }
    #[test]
    fn combined_heat_brew_infers_start_at_target_without_a_second_work_command() {
        let mut c = heating();
        for temperature in [85, 89, 91] {
            c.now += 100.0;
            c.weight(0.0, Some(0.0), false, c.now);
            let now = c.now + 10.0;
            reply(&mut c, "machine", 0, &[0, 90, 0, temperature, 1, 0], now);
            assert_eq!(c.phase(), "heating");
            assert_eq!(c.summary["extractionDurationMs"], 0.0);
            assert!(c.summary["extractionStartedAtMs"].is_null());
        }
        let reached = c.now + 10.0;
        reply(&mut c, "machine", 0, &[0, 90, 0, 92, 1, 0], reached);
        assert_eq!(c.phase(), "heating");
        assert!(c.summary["extractionStartedAtMs"].is_null());
        for i in 1..=20 {
            c.now = reached + i as f64 * 100.0;
            c.weight(0.0, Some(0.0), false, c.now);
            if i < 20 {
                assert_eq!(c.phase(), "heating");
                assert!(c.summary["extractionStartedAtMs"].is_null());
            }
        }
        let started = reached + 2000.0 - c.origin;
        assert_eq!(c.phase(), "extracting");
        assert_eq!(c.summary["extractionStartedAtMs"], started);
        assert_eq!(c.summary["timingSource"], "temperatureTarget");
        assert!(c.pending.is_none());
        assert!(c.queue.is_empty());
        assert_eq!(
            c.events
                .iter()
                .filter(|e| e["type"] == "commandTransmitted" && e["command"] == "Start")
                .count(),
            1
        );
        c.now += 100.0;
        c.weight(0.0, Some(0.0), false, c.now);
        assert_eq!(c.summary["extractionDurationMs"], 100.0);
        let now = c.now + 10.0;
        reply(&mut c, "machine", 0, &[0, 90, 0, 91, 1, 0], now);
        assert_eq!(c.summary["extractionStartedAtMs"], started);
        assert!(c.summary["flowStartedAtMs"].is_null());
        c.stop("manual");
        send_next(&mut c);
        assert_eq!(
            c.pending.as_ref().unwrap().bytes,
            protocol::machine(2, &[1, 0])
        );
        confirm_stop(&mut c);
        for _ in 0..33 {
            c.now += 100.0;
            c.weight(0.0, Some(0.0), false, c.now);
        }
        assert_eq!(c.phase(), "completed");
        assert_eq!(
            c.record()["summary"]["extractionDurationMs"],
            c.now - c.origin - started
        );
    }
    #[test]
    fn already_hot_machine_starts_clock_only_after_combined_operation_is_confirmed() {
        let mut value = config();
        value["mode"] = json!("hotExtraction");
        value["machineContext"] = json!({"targetTemperatureC":90});
        let mut c = Control::new(value, 0.0).unwrap();
        preflight(&mut c);
        assert!(c.summary["extractionStartedAtMs"].is_null());
        send_next(&mut c);
        complete(&mut c, 30.0, 13, &[1]);
        c.now += 20.0;
        c.weight(0.0, Some(0.0), false, c.now);
        send_next(&mut c);
        complete(&mut c, 30.0, 0, &[0, 90, 0, 93, 0, 0]);
        send_next(&mut c);
        complete(&mut c, 30.0, 2, &[1]);
        assert!(c.summary["extractionStartedAtMs"].is_null());
        send_next(&mut c);
        complete(&mut c, 30.0, 0, &[0, 90, 0, 93, 1, 0]);
        assert_eq!(c.phase(), "heating");
        let reached = c.now;
        for i in 1..=20 {
            c.now = reached + i as f64 * 100.0;
            c.weight(0.0, Some(0.0), false, c.now);
        }
        assert_eq!(c.phase(), "extracting");
        assert_eq!(c.summary["extractionStartedAtMs"], c.now - c.origin);
        assert!(c.queue.is_empty());
    }
    #[test]
    fn cancelled_combined_heating_ignores_late_target_responses() {
        for reason in ["manual", "background", "connectionLost"] {
            let mut c = heating();
            let now = c.heat_poll_at;
            c.last_received = now;
            at(&mut c, now);
            assert_eq!(c.pending.as_ref().unwrap().kind, Kind::HeatStatus);
            c.stop(reason);
            complete(&mut c, 20.0, 0, &[0, 90, 0, 92, 1, 0]);
            send_next(&mut c);
            assert_eq!(
                c.pending.as_ref().unwrap().bytes,
                protocol::machine(2, &[1, 0])
            );
            confirm_stop(&mut c);
            assert!(c.summary["extractionStartedAtMs"].is_null());
        }
    }
    #[test]
    fn combined_heating_polls_below_target_without_starting_the_clock() {
        let mut c = heating();
        for temperature in [86, 90, 91] {
            let now = c.heat_poll_at;
            c.last_received = now;
            at(&mut c, now);
            assert_eq!(c.pending.as_ref().unwrap().kind, Kind::HeatStatus);
            complete(&mut c, 30.0, 0, &[0, 90, 0, temperature, 1, 0]);
            assert_eq!(c.phase(), "heating");
            assert!(c.queue.is_empty());
            assert!(c.summary["extractionStartedAtMs"].is_null());
        }
    }
    #[test]
    fn brew_only_clock_starts_on_transmission_before_flow_or_status_confirmation() {
        let mut c = new();
        startup(&mut c);
        let started = c.summary["extractionStartedAtMs"].as_f64().unwrap();
        c.now += 100.0;
        c.weight(0.0, Some(0.0), false, c.now);
        assert_eq!(
            c.summary["extractionDurationMs"],
            c.now - c.origin - started
        );
        assert!(c.summary["flowStartedAtMs"].is_null());
    }
    #[test]
    fn history_requires_five_seconds_of_actual_extraction_not_settling() {
        for duration in [4999.0, 5000.0] {
            let mut c = new();
            startup(&mut c);
            let start = c.summary["extractionStartedAtMs"].as_f64().unwrap() + c.origin;
            while c.now < start + duration {
                c.now = (c.now + 100.0).min(start + duration);
                c.weight(0.0, Some(0.0), false, c.now);
                c.tick();
            }
            let now = c.now;
            assert_eq!(at(&mut c, now)["retainHistory"], false);
            c.stop("manual");
            confirm_stop(&mut c);
            for _ in 0..33 {
                c.now += 100.0;
                c.weight(0.0, Some(0.0), false, c.now);
            }
            let now = c.now;
            let batch = at(&mut c, now);
            assert_eq!(c.phase(), "completed");
            assert_eq!(batch["retainHistory"], duration >= 5000.0);
            assert_eq!(c.summary["learningApplied"], false);
        }
        let mut c = new();
        c.fault("invalidSample");
        assert_eq!(at(&mut c, 0.0)["retainHistory"], false);
    }
    #[test]
    fn five_queries_per_device_use_medians_before_any_tare_or_start() {
        let mut value = config();
        value["latency"] = json!({"machineStopRttMs":999,"scaleQueryRttMs":999});
        let mut c = Control::new(value, 0.0).unwrap();
        assert_eq!(c.phase(), "measuring");
        assert_eq!(c.latency, json!({}));
        preflight(&mut c);
        assert_eq!(
            c.summary["preflightRtt"]["machineSamplesMs"]
                .as_array()
                .unwrap()
                .len(),
            5
        );
        assert_eq!(
            c.summary["preflightRtt"]["scaleSamplesMs"]
                .as_array()
                .unwrap()
                .len(),
            5
        );
        assert_eq!(c.latency["machineStatusRttMs"], 43.0);
        assert_eq!(c.latency["scaleQueryRttMs"], 24.0);
        assert!(c.latency["machineStopRttMs"].is_null());
        assert_eq!(c.queue.front().unwrap().kind, Kind::Tare);
        assert!(
            !c.events
                .iter()
                .any(|e| e["command"] == "Tare" || e["command"] == "Start")
        );
        assert_eq!(c.summary["preflightRtt"]["statistic"], "median");
    }
    #[test]
    fn preflight_timeout_never_tares_or_starts() {
        let mut c = new();
        send_next(&mut c);
        let deadline = c.now + 2001.0;
        at(&mut c, deadline);
        assert_eq!(c.summary["reason"], "preflightFailed");
        assert_eq!(c.phase(), "fault");
        assert!(c.queue.is_empty());
        assert!(!c.events.iter().any(|e| e["command"] == "Tare"));
        assert!(c.trained.is_none());
    }
    #[test]
    fn shot_limit_is_five_minutes_from_the_origin() {
        let mut c = new();
        startup(&mut c);
        c.now = c.origin + 299_999.0;
        c.last_received = c.now;
        c.tick();
        assert_ne!(c.summary["reason"], "timeLimit");
        c.now = c.origin + 300_001.0;
        c.last_received = c.now;
        c.tick();
        assert_eq!(c.summary["reason"], "timeLimit");
        assert_eq!(c.phase(), "stopping");
    }
    #[test]
    fn post_stop_observation_is_limited_to_two_minutes() {
        let mut c = new();
        startup(&mut c);
        c.stop("manual");
        confirm_stop(&mut c);
        let stopped = c.origin + math::num(&c.summary, "stopElapsedMs");
        c.now = stopped + 119_999.0;
        c.last_received = c.now;
        c.tick();
        assert_ne!(c.summary["reason"], "timeLimit");
        c.now = stopped + 120_001.0;
        c.last_received = c.now;
        c.tick();
        assert_eq!(c.summary["reason"], "timeLimit");
        assert_eq!(c.phase(), "fault");
    }
    #[test]
    fn preflight_write_failure_and_invalid_reply_abort_without_starting() {
        let mut c = new();
        send_next(&mut c);
        let id = c.pending.as_ref().unwrap().id;
        let now = c.now + 1.0;
        c.apply(&json!({"op":"written","id":id,"error":true,"nowMs":now}));
        assert_eq!(c.summary["reason"], "preflightFailed");
        assert!(!c.events.iter().any(|e| e["command"] == "Tare"));
        let mut c = new();
        send_next(&mut c);
        complete(&mut c, 20.0, 0, &[0, 90, 0, 90, 3, 0]);
        assert_eq!(c.summary["reason"], "preflightFailed");
    }
    #[test]
    fn unsolicited_scale_frames_do_not_satisfy_battery_probe() {
        let mut c = new();
        for _ in 0..5 {
            send_next(&mut c);
            complete(&mut c, 40.0, 0, &[0, 90, 0, 90, 0, 0]);
        }
        send_next(&mut c);
        let now = c.now + 1.0;
        reply(&mut c, "scale", 6, &[0], now);
        assert_eq!(c.pending.as_ref().unwrap().kind, Kind::ScaleProbe);
        assert!(c.scale_probes.is_empty());
    }
    #[test]
    fn legacy_scale_does_not_fabricate_query_rtt() {
        let mut value = config();
        value["scaleModel"] = json!("OLD_DOUBLE");
        let mut c = Control::new(value, 0.0).unwrap();
        preflight(&mut c);
        assert_eq!(c.summary["preflightRtt"]["scaleQuerySupported"], false);
        assert!(c.scale_probes.is_empty());
        assert!(c.latency["scaleQueryRttMs"].is_null());
        assert_eq!(c.queue.front().unwrap().bytes, [0]);
    }
    #[test]
    fn cancelling_or_disconnect_during_preflight_never_sends_a_mutation() {
        let mut c = new();
        send_next(&mut c);
        c.stop("manual");
        assert_eq!(c.phase(), "fault");
        assert!(c.queue.is_empty());
        assert!(!c.events.iter().any(|e| e["command"] == "Tare"));
        let mut c = new();
        c.apply(&json!({"op":"disconnected","role":"machine","nowMs":1}));
        assert_eq!(c.summary["reason"], "connectionLost");
    }
    #[test]
    fn tare_waits_for_fresh_zero_and_retries_outside_tolerance() {
        for zero in [-0.2, 0.0, 0.2] {
            let mut c = new();
            preflight(&mut c);
            send_next(&mut c);
            c.now += 1.0;
            c.weight(0.0, Some(0.0), false, c.now);
            complete(&mut c, 20.0, 13, &[1]);
            assert_eq!(c.phase(), "preparing");
            let completed = c.now;
            c.weight(0.0, Some(0.0), false, completed - 1.0);
            assert_eq!(c.phase(), "preparing");
            c.now += 20.0;
            c.weight(0.21, Some(0.0), false, c.now);
            assert_eq!(c.phase(), "preparing");
            assert_eq!(c.queue.len(), 1);
            assert_eq!(c.queue.front().unwrap().kind, Kind::Tare);
            // Repeated weight reports during the queued/in-flight retry cannot start or requeue.
            c.now += 10.0;
            c.weight(zero, Some(0.0), false, c.now);
            assert_eq!(c.queue.len(), 1);
            send_next(&mut c);
            complete(&mut c, 20.0, 13, &[1]);
            assert_eq!(c.phase(), "preparing");
            c.now += 20.0;
            c.weight(zero, Some(0.0), false, c.now);
            assert_eq!(c.phase(), "starting");
            assert_eq!(c.queue.front().unwrap().kind, Kind::BeforeStart);
            assert!(c.summary["reason"].is_null());
        }
    }
    #[test]
    fn missing_zero_measurements_retry_without_fault_or_remeasuring_rtt() {
        let mut c = new();
        preflight(&mut c);
        for _ in 0..3 {
            send_next(&mut c);
            assert_eq!(c.pending.as_ref().unwrap().kind, Kind::Tare);
            complete(&mut c, 20.0, 13, &[1]);
            let now = c.now + 5001.0;
            at(&mut c, now);
            assert_eq!(c.phase(), "preparing");
            assert_eq!(c.queue.len(), 1);
            assert_eq!(c.queue.front().unwrap().kind, Kind::Tare);
            assert!(c.summary["reason"].is_null());
        }
        assert_eq!(c.machine_probes.len(), 5);
        assert_eq!(c.scale_probes.len(), 5);
        c.stop("manual");
        assert_eq!(c.phase(), "fault");
        assert!(c.queue.is_empty());
    }
    #[test]
    fn tare_is_bounded_to_initial_attempt_plus_three_retries() {
        let mut c = new();
        preflight(&mut c);
        for attempt in 0..4 {
            send_next(&mut c);
            assert_eq!(c.pending.as_ref().unwrap().kind, Kind::Tare);
            complete(&mut c, 20.0, 13, &[1]);
            c.now += 20.0;
            c.weight(0.5, Some(0.0), false, c.now);
            if attempt < MAX_TARE_RETRIES {
                assert_eq!(c.phase(), "preparing");
                assert_eq!(c.queue.len(), 1);
                assert_eq!(c.queue.front().unwrap().kind, Kind::Tare);
            } else {
                assert_eq!(c.phase(), "fault");
                assert_eq!(c.summary["reason"], "tareFailed");
                assert!(c.queue.is_empty());
                assert!(c.pending.is_none());
            }
        }
        assert_eq!(
            c.events
                .iter()
                .filter(|event| event["type"] == "tareZeroRetry")
                .count(),
            3
        );
        assert_eq!(
            c.events
                .iter()
                .filter(|event| event["type"] == "tareRequested")
                .count(),
            4
        );
    }
    #[test]
    fn legacy_tare_waits_for_zero_after_write_completion() {
        let mut value = config();
        value["scaleModel"] = json!("OLD_DOUBLE");
        let mut c = Control::new(value, 0.0).unwrap();
        preflight(&mut c);
        send_next(&mut c);
        let id = c.pending.as_ref().unwrap().id;
        c.apply(&json!({"op":"written","id":id,"nowMs":c.now+10.0}));
        assert_eq!(c.phase(), "preparing");
        c.now += 10.0;
        c.weight(0.0, None, false, c.now);
        assert_eq!(c.phase(), "starting");
        assert_eq!(c.queue.front().unwrap().kind, Kind::BeforeStart);
    }
    #[test]
    fn failed_tare_command_does_not_start_machine() {
        let mut c = new();
        preflight(&mut c);
        send_next(&mut c);
        complete(&mut c, 20.0, 13, &[0]);
        assert_eq!(c.phase(), "fault");
        assert_eq!(c.summary["reason"], "tareFailed");
        assert!(c.queue.is_empty());
    }
    #[test]
    fn reply_before_gatt_completion_preserves_single_operation_ownership() {
        let mut c = new();
        send_next(&mut c);
        let id = c.pending.as_ref().unwrap().id;
        let now = c.now + 40.0;
        reply(&mut c, "machine", 0, &[0, 90, 0, 90, 0, 0], now);
        assert!(c.pending.is_some());
        assert!(c.machine_probes.is_empty());
        c.apply(&json!({"op":"written","id":id,"nowMs":now+10.0}));
        assert_eq!(c.machine_probes, [40.0]);
        assert!(c.pending.is_none());
    }
    #[test]
    fn native_receive_predicts_stops_once_and_learns_without_javascript() {
        let mut config = config();
        config["targetGrams"] = json!(38);
        let mut c = Control::new(config, 0.0).unwrap();
        startup(&mut c);
        for i in 1..=200 {
            c.now += 100.0;
            c.weight(i as f64 * 0.2, Some(2.0), false, c.now);
            c.tick();
            if c.stop_latched {
                break;
            }
        }
        assert_eq!(c.summary["reason"], "target");
        assert!(math::num(&c.summary, "stopWeightGrams") < 38.0);
        assert!((math::num(&c.summary, "stopDecisionFlow") - 2.0).abs() < 1e-9);
        assert!((c.summary["stopFeatures"][1].as_f64().unwrap() - 2.0 / 3.0).abs() < 1e-12);
        assert_eq!(c.pending.as_ref().unwrap().kind, Kind::Stop);
        complete(&mut c, 10.0, 2, &[1]);
        send_next(&mut c);
        complete(&mut c, 20.0, 0, &[0, 90, 0, 90, 0, 0]);
        assert_eq!(c.phase(), "settling");
        let stop_weight = math::num(&c.summary, "stopWeightGrams");
        let mut weight = stop_weight;
        while weight < 38.0 {
            weight = (weight + 0.2).min(38.0);
            c.now += 100.0;
            c.weight(weight, Some(0.0), false, c.now);
        }
        for _ in 0..60 {
            c.now += 100.0;
            c.weight(38.0, Some(0.0), false, c.now);
            if c.phase() == "completed" {
                break;
            }
        }
        assert_eq!(c.phase(), "completed");
        assert_eq!(c.summary["learningApplied"], true);
        assert_eq!(
            c.trained.as_ref().unwrap().learned_shots,
            Model::default().learned_shots + 1
        );
        assert_eq!(c.latency["machineStatusRttMs"], 43.0);
        assert_eq!(
            c.events
                .iter()
                .filter(|e| e["type"] == "commandTransmitted" && e["command"] == "Stop")
                .count(),
            1
        );
        assert!(c.summary["stopFeatures"].is_array());
    }
    #[test]
    fn stop_freezes_the_decision_prediction_for_the_result_card() {
        let mut config = config();
        config["targetGrams"] = json!(38);
        let mut c = Control::new(config, 0.0).unwrap();
        startup(&mut c);
        for i in 1..=200 {
            c.now += 100.0;
            c.weight(i as f64 * 0.2, Some(2.0), false, c.now);
            c.tick();
            if c.stop_latched {
                break;
            }
        }
        assert!(c.stop_latched);
        assert!(c.summary["predictionFeatures"].is_array());
        let prediction = c.summary["predictedFinalGrams"].clone();
        let features = c.summary["predictionFeatures"].clone();
        let reported = c.summary["reportedFlowMean"].clone();
        let stop_weight = math::num(&c.summary, "stopWeightGrams");

        c.now += 100.0;
        c.weight(stop_weight + 1.0, Some(0.0), false, c.now);
        c.tick();

        assert_eq!(c.summary["predictedFinalGrams"], prediction);
        assert_eq!(c.summary["predictionFeatures"], features);
        assert_eq!(c.summary["reportedFlowMean"], reported);
        assert!(math::num(&c.summary, "weightGrams") > stop_weight);
    }
    #[test]
    fn missing_stop_ack_retries_twice_then_verifies_status() {
        let mut c = new();
        startup(&mut c);
        c.stop("manual");
        send_next(&mut c);
        let id = c.pending.as_ref().unwrap().id;
        let first = c.now;
        c.apply(&json!({"op":"written","id":id,"nowMs":first+10.0}));
        assert_eq!(c.stop_attempts, 1);

        c.last_received = first + 190.0;
        at(&mut c, first + 190.0);
        assert_eq!(c.stop_attempts, 2);
        assert_eq!(c.pending.as_ref().unwrap().kind, Kind::Stop);

        c.apply(&json!({"op":"written","id":id,"nowMs":first+200.0}));
        c.last_received = first + 380.0;
        at(&mut c, first + 380.0);
        assert_eq!(c.stop_attempts, 3);
        c.apply(&json!({"op":"written","id":id,"nowMs":first+390.0}));

        c.last_received = first + 600.0;
        at(&mut c, first + 600.0);
        assert_eq!(c.stop_attempts, 3);
        assert_eq!(
            c.events.iter().filter(|e| e["type"] == "stopRetry").count(),
            2
        );

        c.last_received = first + 2500.0;
        at(&mut c, first + 2500.0);
        send_next(&mut c);
        assert_eq!(c.pending.as_ref().unwrap().kind, Kind::StopStatus);
        complete(&mut c, 10.0, 0, &[0, 90, 0, 90, 0, 0]);
        assert_eq!(c.summary["stopConfirmed"], true);
        assert_eq!(c.phase(), "settling");
    }
    #[test]
    fn unconfirmed_stop_completes_on_zero_flow_without_fault_or_learning() {
        let mut c = new();
        startup(&mut c);
        c.now += 6000.0;
        c.last_received = c.now;
        c.weight(5.0, Some(1.0), false, c.now);
        c.stop("manual");
        send_next(&mut c);
        let id = c.pending.as_ref().unwrap().id;
        let first = c.now;
        c.apply(&json!({"op":"written","id":id,"nowMs":first+10.0}));
        c.last_received = first + 200.0;
        at(&mut c, first + 200.0);
        c.apply(&json!({"op":"written","id":id,"nowMs":first+210.0}));
        c.last_received = first + 400.0;
        at(&mut c, first + 400.0);
        c.apply(&json!({"op":"written","id":id,"nowMs":first+410.0}));

        for step in 1..=9 {
            c.now = first + step as f64 * 1000.0;
            c.weight(5.0 + (step - 1) as f64 * 0.1, Some(1.0), false, c.now);
            c.tick();
        }
        assert_eq!(c.summary["reason"], "stopUnconfirmed");
        assert_eq!(c.phase(), "settling");
        assert_eq!(c.summary["stopConfirmed"], false);

        for step in 0..=45 {
            c.now = first + 9100.0 + step as f64 * 100.0;
            c.weight(5.8, Some(0.0), false, c.now);
            if c.phase() == "completed" {
                break;
            }
        }
        assert_eq!(c.phase(), "completed");
        assert_eq!(c.summary["reason"], "stopUnconfirmed");
        assert_eq!(c.summary["stopConfirmed"], false);
        assert_eq!(c.summary["finalGrams"], 5.8);
        assert_eq!(c.summary["learningApplied"], false);
        assert!(c.trained.is_none());
        assert!(crate::history::retain_history(&c.summary));
        assert!(c.events.iter().any(|e| e["type"] == "stopUnconfirmed"));
    }
    #[test]
    fn stop_write_error_latches_unconfirmed_instead_of_faulting() {
        let mut c = new();
        startup(&mut c);
        c.stop("manual");
        send_next(&mut c);
        let id = c.pending.as_ref().unwrap().id;
        let now = c.now + 10.0;
        c.apply(&json!({"op":"written","id":id,"error":true,"nowMs":now}));
        assert_eq!(c.summary["reason"], "stopUnconfirmed");
        assert_eq!(c.phase(), "settling");
        assert_eq!(c.summary["stopConfirmed"], false);
        assert!(c.trained.is_none());
    }
    #[test]
    fn machine_standby_twice_during_extraction_latches_stop_without_a_new_command() {
        let mut c = new();
        startup(&mut c);
        // Arm the running-state tracker with the machine's extraction state (brew mode: state 3)
        // and keep the scale reporting across the five seconds history retention requires.
        c.now += 100.0;
        c.weight(5.0, Some(1.0), false, c.now);
        let now = c.now;
        reply(&mut c, "machine", 0, &[0, 90, 0, 90, 3, 0], now);
        c.last_received = c.now;
        assert!(!c.stop_latched);
        for _ in 0..5 {
            c.now += 1000.0;
            c.weight(5.0, Some(1.0), false, c.now);
        }
        // One standby report alone is not a stop.
        c.now += 1040.0;
        let now = c.now;
        reply(&mut c, "machine", 0, &[0, 90, 0, 90, 0, 0], now);
        c.last_received = c.now;
        assert!(!c.stop_latched);
        // The second consecutive standby report latches the stop at the machine's own stop.
        c.now += 1040.0;
        let now = c.now;
        reply(&mut c, "machine", 0, &[0, 90, 0, 89, 0, 0], now);
        c.last_received = c.now;
        assert!(c.stop_latched);
        assert_eq!(c.summary["reason"], "machineStopped");
        assert_eq!(c.phase(), "settling");
        assert_eq!(c.summary["stopConfirmed"], true);
        assert_eq!(math::num(&c.summary, "stopWeightGrams"), 5.0);
        assert_eq!(c.summary["stopElapsedMs"], c.now - c.origin);
        assert!(
            c.events
                .iter()
                .any(|e| e["type"] == "stopRequested:machineStopped")
        );
        assert!(c.events.iter().any(|e| e["type"] == "stopConfirmed"));
        assert!(
            !c.events
                .iter()
                .any(|e| e["type"] == "commandTransmitted" && e["command"] == "Stop")
        );
        assert!(c.queue.is_empty());
        // Drips keep accumulating after the machine stopped; only stable zero flow finishes.
        c.now += 100.0;
        c.weight(6.0, Some(0.0), false, c.now);
        c.now += 100.0;
        c.weight(7.0, Some(0.0), false, c.now);
        for _ in 0..25 {
            c.now += 100.0;
            c.weight(7.0, Some(0.0), false, c.now);
        }
        assert_eq!(c.phase(), "settling");
        for _ in 0..15 {
            c.now += 100.0;
            c.weight(7.0, Some(0.0), false, c.now);
            if c.phase() == "completed" {
                break;
            }
        }
        assert_eq!(c.phase(), "completed");
        assert_eq!(c.summary["reason"], "machineStopped");
        assert_eq!(c.summary["finalGrams"], 7.0);
        assert_eq!(c.summary["learningApplied"], false);
        assert!(c.trained.is_none());
        assert!(crate::history::retain_history(&c.summary));
    }
    #[test]
    fn combined_mode_machine_standby_twice_latches_without_a_new_command() {
        let mut c = heating();
        let now = c.heat_poll_at;
        c.last_received = now;
        at(&mut c, now);
        complete(&mut c, 30.0, 0, &[0, 90, 0, 92, 1, 0]);
        let reached = c.now;
        for i in 1..=20 {
            c.now = reached + i as f64 * 100.0;
            c.weight(0.0, Some(0.0), false, c.now);
        }
        assert_eq!(c.phase(), "extracting");
        // Running state (state 1) arms the tracker after the combined clock starts.
        c.now += 100.0;
        c.weight(0.0, Some(0.0), false, c.now);
        let now = c.now;
        reply(&mut c, "machine", 0, &[0, 90, 0, 92, 1, 0], now);
        c.last_received = c.now;
        c.now += 1040.0;
        let now = c.now;
        reply(&mut c, "machine", 0, &[0, 90, 0, 91, 0, 0], now);
        c.last_received = c.now;
        assert!(!c.stop_latched);
        c.now += 1040.0;
        let now = c.now;
        reply(&mut c, "machine", 0, &[0, 90, 0, 91, 0, 0], now);
        c.last_received = c.now;
        assert!(c.stop_latched);
        assert_eq!(c.summary["reason"], "machineStopped");
        assert_eq!(c.phase(), "settling");
        assert_eq!(c.summary["stopConfirmed"], true);
        assert!(c.queue.is_empty());
        assert!(
            !c.events
                .iter()
                .any(|e| e["type"] == "commandTransmitted" && e["command"] == "Stop")
        );
    }
    #[test]
    fn machine_standby_after_the_app_stop_keeps_the_original_reason() {
        let mut c = new();
        startup(&mut c);
        c.stop("manual");
        confirm_stop(&mut c);
        c.last_received = c.now;
        for state in 0u8..3 {
            c.now += 100.0;
            let now = c.now;
            reply(&mut c, "machine", 0, &[0, 90, 0, 90, state, 0], now);
            c.last_received = c.now;
        }
        assert_eq!(c.summary["reason"], "manual");
        assert_eq!(c.phase(), "settling");
        assert_eq!(c.summary["stopConfirmed"], true);
    }
    #[test]
    fn a_single_machine_standby_during_heating_is_ignored() {
        let mut c = heating();
        let now = c.heat_poll_at;
        c.last_received = now;
        at(&mut c, now);
        complete(&mut c, 30.0, 0, &[0, 90, 0, 90, 0, 0]);
        assert!(!c.stop_latched);
        assert_eq!(c.phase(), "heating");
        assert!(c.summary["extractionStartedAtMs"].is_null());
    }
    #[test]
    fn machine_standby_twice_during_heating_faults_without_a_start_clock() {
        let mut c = heating();
        for _ in 0..2 {
            let now = c.heat_poll_at;
            c.last_received = now;
            at(&mut c, now);
            complete(&mut c, 30.0, 0, &[0, 90, 0, 90, 0, 0]);
        }
        assert_eq!(c.phase(), "fault");
        assert_eq!(c.summary["reason"], "machineStopped");
        assert_eq!(c.summary["stopConfirmed"], true);
        assert!(c.summary["extractionStartedAtMs"].is_null());
        assert!(
            c.events
                .iter()
                .any(|e| e["type"] == "stopRequested:machineStopped")
        );
        assert!(c.events.iter().any(|e| e["type"] == "fault:machineStopped"));
        assert!(
            !c.events
                .iter()
                .any(|e| e["type"] == "commandTransmitted" && e["command"] == "Stop")
        );
        assert!(!crate::history::retain_history(&c.summary));
    }
    #[test]
    fn machine_standby_immediately_after_start_confirmation_latches_without_running_frame() {
        let mut c = new();
        preflight(&mut c);
        send_next(&mut c);
        complete(&mut c, 30.0, 13, &[1]);
        c.now += 20.0;
        c.weight(0.0, Some(0.0), false, c.now);
        send_next(&mut c);
        complete(&mut c, 30.0, 0, &[0, 90, 0, 90, 0, 0]);
        send_next(&mut c);
        complete(&mut c, 30.0, 2, &[1]);
        send_next(&mut c);
        complete(&mut c, 30.0, 0, &[0, 90, 0, 90, 3, 0]);
        assert_eq!(c.phase(), "extracting");
        for expected_stopped in [false, true] {
            c.now += 100.0;
            let now = c.now;
            reply(&mut c, "machine", 0, &[0, 90, 0, 90, 0, 0], now);
            c.last_received = c.now;
            assert_eq!(c.stop_latched, expected_stopped);
        }
        assert_eq!(c.summary["reason"], "machineStopped");
        assert_eq!(c.phase(), "settling");
    }
    #[test]
    fn stale_scale_requests_native_stop_and_disconnection_prevents_learning() {
        let mut c = new();
        startup(&mut c);
        let now = c.last_received + 1501.0;
        at(&mut c, now);
        assert_eq!(c.summary["reason"], "staleScale");
        c.apply(&json!({"op":"disconnected","role":"machine","nowMs":now+1.0}));
        assert_eq!(c.phase(), "fault");
        assert_eq!(c.summary["reason"], "staleScale");
        assert!(c.trained.is_none());
    }
    #[test]
    fn failed_start_write_still_allows_a_stop_attempt() {
        let mut c = new();
        startup(&mut c);
        c.set_phase("starting");
        c.enqueue("machine", Kind::Start, protocol::machine(2, &[2, 1]));
        send_next(&mut c);
        let id = c.pending.as_ref().unwrap().id;
        let now = c.now + 1.0;
        c.apply(&json!({"op":"written","id":id,"error":true,"nowMs":now}));
        assert_eq!(c.pending.as_ref().unwrap().kind, Kind::Stop);
    }
    #[test]
    fn stop_is_latched_and_invalid_clock_cannot_change_state() {
        let mut c = new();
        startup(&mut c);
        c.stop("manual");
        c.stop("manual");
        assert_eq!(c.queue.iter().filter(|p| p.kind == Kind::Stop).count(), 1);
        assert_eq!(
            c.apply(&json!({"op":"tick","nowMs":1}))["error"],
            "invalidClock"
        );
    }
    #[test]
    fn completed_result_survives_native_shutdown_disconnect() {
        let mut c = new();
        c.set_phase("completed");
        c.summary["learningApplied"] = json!(true);
        c.apply(&json!({"op":"disconnected","role":"machine","nowMs":1}));
        assert_eq!(c.phase(), "completed");
        assert_eq!(c.summary["learningApplied"], true);
    }
    fn confirm_stop(c: &mut Control) {
        if c.pending.is_none() {
            send_next(c);
        }
        complete(c, 10.0, 2, &[1]);
        send_next(c);
        complete(c, 10.0, 0, &[0, 90, 0, 90, 0, 0]);
    }
    #[test]
    fn manual_background_and_failure_stops_never_train() {
        for reason in ["manual", "background", "connectionLost", "storageFailed"] {
            let mut c = new();
            startup(&mut c);
            c.stop(reason);
            confirm_stop(&mut c);
            for _ in 0..33 {
                c.now += 100.0;
                c.weight(0.0, Some(0.0), false, c.now);
            }
            assert_eq!(c.summary["learningApplied"], false);
            assert!(c.trained.is_none());
        }
    }
    #[test]
    fn stable_zero_flow_finishes_at_3000_ms_with_the_current_weight() {
        let mut c = new();
        startup(&mut c);
        c.stop("manual");
        confirm_stop(&mut c);
        c.now += 100.0;
        c.weight(19.8, Some(0.0), false, c.now);
        let mut zero_since = c.zero.map(|(since, _)| since);
        for _ in 0..60 {
            c.now += 100.0;
            c.weight(19.8, Some(0.0), false, c.now);
            zero_since = zero_since.or_else(|| c.zero.map(|(since, _)| since));
            if let Some(since) = zero_since
                && c.now - since < ZERO_FLOW_HOLD_MS
            {
                assert_eq!(c.phase(), "settling", "{}", c.now - since);
            }
            if c.phase() == "completed" {
                break;
            }
        }
        assert_eq!(c.phase(), "completed");
        assert_eq!(c.now - zero_since.unwrap(), ZERO_FLOW_HOLD_MS);
        assert_eq!(c.summary["finalGrams"], 19.8);
        assert!((math::num(&c.summary, "errorGrams") + 0.2).abs() < 1e-9);
        assert!(
            c.events
                .iter()
                .any(|event| event["type"] == "zeroFlowHeld3000ms")
        );
    }
    #[test]
    fn nonzero_drip_resets_stabilization_and_missing_samples_do_not_finish() {
        let mut c = new();
        startup(&mut c);
        c.stop("manual");
        confirm_stop(&mut c);
        for _ in 0..10 {
            c.now += 100.0;
            c.weight(0.0, Some(0.0), false, c.now);
        }
        assert_eq!(c.phase(), "settling");
        c.now += 100.0;
        c.weight(0.1, Some(0.0), false, c.now);
        for _ in 0..15 {
            c.now += 100.0;
            c.weight(0.1, Some(0.0), false, c.now);
        }
        assert_eq!(c.phase(), "settling");
        let now = c.now + 1600.0;
        at(&mut c, now);
        assert_eq!(c.phase(), "fault");
        assert_eq!(c.summary["reason"], "staleScale");
        assert!(c.trained.is_none());
    }
    #[test]
    fn dot_batched_weight_updates_do_not_interrupt_extraction() {
        let mut config = config();
        config["targetGrams"] = json!(38);
        let mut c = Control::new(config, 0.0).unwrap();
        startup(&mut c);
        let start = c.now + 100.0;
        // Anonymized notification timings and weights from an interrupted DOT shot.
        for (elapsed, weight, flow) in [
            (0.0, 1.4, 1.4),
            (120.180833, 2.1, 2.1),
            (237.251562, 2.9, 2.9),
            (299.019427, 3.0, 3.0),
            (419.600885, 3.7, 3.7),
            (544.051666, 3.9, 3.7),
            (597.250885, 4.4, 4.0),
            (723.6525, 5.1, 4.6),
            (837.951718, 5.2, 4.0),
            (898.83302, 5.4, 4.0),
            (1019.648802, 6.3, 4.9),
            (1138.545208, 6.5, 4.4),
            (1199.013593, 7.5, 4.6),
        ] {
            let mut payload = Vec::from(((weight * 10.0_f64).round() as i32).to_be_bytes());
            payload.extend(((flow * 10.0_f64).round() as i16).to_be_bytes());
            payload.extend([0, 0, 0]);
            let bytes = protocol::scale(1, 1, &payload);
            let now = start + elapsed;
            c.apply(
                &json!({"op":"data","role":"scale","bytes":bytes,"receivedMs":now,"nowMs":now}),
            );
            assert_eq!(
                c.phase(),
                "extracting",
                "stopped at {weight} g: {}",
                c.summary["reason"]
            );
        }
        assert_eq!(c.summary["weightGrams"], 7.5);
        assert!(!c.stop_latched);
    }
    #[test]
    fn dot_two_gram_refresh_does_not_stop_at_three_grams() {
        let mut c = new();
        c.config["targetGrams"] = json!(38);
        startup(&mut c);
        let start = c.now + 100.0;
        // Anonymized follow-up trace captured from the previously installed native binary.
        for (elapsed, weight) in [
            (0.0, 0.0),
            (116.626146, 0.5),
            (175.882396, 0.7),
            (296.495833, 0.7),
            (419.355885, 1.6),
            (475.975729, 1.8),
            (595.250208, 3.0),
            (716.982760, 3.2),
            (776.603385, 3.3),
            (896.689062, 5.3),
        ] {
            let mut payload = Vec::from(((weight * 10.0_f64).round() as i32).to_be_bytes());
            payload.extend(((weight * 10.0_f64).round() as i16).to_be_bytes());
            payload.extend([0, 0, 0]);
            let bytes = protocol::scale(1, 1, &payload);
            let now = start + elapsed;
            c.apply(
                &json!({"op":"data","role":"scale","bytes":bytes,"receivedMs":now,"nowMs":now}),
            );
            assert_eq!(c.phase(), "extracting");
            assert!(!c.stop_latched);
        }
    }
    #[test]
    fn large_weight_jumps_and_sustained_excess_flow_only_exclude_learning() {
        for jump in [true, false] {
            let mut c = new();
            c.config["targetGrams"] = json!(200);
            startup(&mut c);
            for i in 0..=8 {
                c.now += 100.0;
                let weight = if jump {
                    if i == 0 { 0.0 } else { 20.0 }
                } else {
                    i as f64 * 2.0
                };
                c.weight(weight, Some(20.0), false, c.now);
                assert_eq!(c.phase(), "extracting");
                assert!(!c.stop_latched);
            }
            assert_eq!(
                c.summary["learningExclusionReason"],
                if jump { "weightJump" } else { "excessFlow" }
            );
            let weight = c.last_weight;
            for _ in 0..10 {
                c.now += 100.0;
                c.weight(weight, Some(0.0), false, c.now);
            }
            assert!(!c.summary["learningExclusionReason"].is_null());
            c.stop("target");
            confirm_stop(&mut c);
            for _ in 0..33 {
                c.now += 100.0;
                c.weight(weight, Some(0.0), false, c.now);
            }
            assert_eq!(c.phase(), "completed");
            assert_eq!(c.summary["learningApplied"], false);
            assert!(c.trained.is_none());
        }
    }
    #[test]
    fn small_weight_declines_do_not_stop_on_negative_calculated_flow() {
        let mut c = new();
        c.config["targetGrams"] = json!(200);
        startup(&mut c);
        for w in [10.0_f64, 10.0, 10.0, 10.0, 10.0, 9.8, 9.6, 9.4, 9.2] {
            let mut payload = Vec::from(((w * 10.0).round() as i32).to_be_bytes());
            payload.extend(0_i16.to_be_bytes());
            payload.extend([0, 0, 0]);
            let now = c.now + 100.0;
            c.apply(&json!({"op":"data","role":"scale","bytes":protocol::scale(1,1,&payload),"receivedMs":now,"nowMs":now}));
            assert_eq!(
                c.phase(),
                "extracting",
                "stopped at {w} g: {}",
                c.summary["reason"]
            );
            assert!(!c.stop_latched);
        }
        assert!(c.samples.last().unwrap().control_flow.unwrap() < -0.5);
    }
    #[test]
    fn cancelling_during_heated_start_delay_never_starts_clock() {
        for reason in ["manual", "background", "connectionLost"] {
            let mut c = heating();
            let now = c.now + 10.0;
            reply(&mut c, "machine", 0, &[0, 90, 0, 92, 1, 0], now);
            assert!(c.extraction_due_at.is_some());
            c.stop(reason);
            for _ in 0..21 {
                c.now += 100.0;
                c.weight(0.0, Some(0.0), false, c.now);
            }
            assert!(c.summary["extractionStartedAtMs"].is_null());
        }
    }
    #[test]
    fn heated_start_watchdog_uses_fixed_delay_despite_later_temperature_drop() {
        let mut c = heating();
        let reached = c.now + 10.0;
        reply(&mut c, "machine", 0, &[0, 90, 0, 92, 1, 0], reached);
        for i in 1..=19 {
            c.now = reached + i as f64 * 100.0;
            c.weight(0.0, Some(0.0), false, c.now);
        }
        let now = c.now;
        reply(&mut c, "machine", 0, &[0, 90, 0, 91, 1, 0], now);
        assert!(c.summary["extractionStartedAtMs"].is_null());
        at(&mut c, reached + 2000.0);
        assert_eq!(c.phase(), "extracting");
        assert_eq!(
            c.summary["extractionStartedAtMs"],
            reached + 2000.0 - c.origin
        );
        assert_eq!(c.brew_sample_start, c.samples.len());
    }
    #[test]
    fn cup_removal_requests_stop_and_excludes_learning() {
        let mut c = new();
        startup(&mut c);
        c.now += 100.0;
        c.weight(2.0, Some(1.0), false, c.now);
        c.now += 100.0;
        c.weight(0.0, Some(0.0), false, c.now);
        assert_eq!(c.summary["reason"], "cupMoved");
        confirm_stop(&mut c);
        assert_eq!(c.phase(), "fault");
        assert!(c.trained.is_none());
    }
    #[test]
    fn stop_during_start_waits_for_native_gatt_ownership() {
        let mut c = new();
        preflight(&mut c);
        send_next(&mut c);
        complete(&mut c, 20.0, 13, &[1]);
        c.now += 20.0;
        c.weight(0.0, Some(0.0), false, c.now);
        send_next(&mut c);
        complete(&mut c, 20.0, 0, &[0, 90, 0, 90, 0, 0]);
        send_next(&mut c);
        assert_eq!(c.pending.as_ref().unwrap().kind, Kind::Start);
        c.stop("background");
        assert_eq!(c.pending.as_ref().unwrap().kind, Kind::Start);
        complete(&mut c, 20.0, 2, &[1]);
        send_next(&mut c);
        assert_eq!(c.pending.as_ref().unwrap().kind, Kind::Stop);
        assert_eq!(
            c.events
                .iter()
                .filter(|e| e["type"] == "commandTransmitted" && e["command"] == "Stop")
                .count(),
            1
        );
    }

    fn scale_config(model: &str) -> Value {
        let mut value = config();
        value["scaleModel"] = json!(model);
        value
    }
    fn bookoo_frame(weight: f64, flow: f64) -> Vec<u8> {
        let mut payload = [0u8; 17];
        payload[3] = 1;
        payload[4] = if weight < 0.0 { 0x2d } else { 0x2b };
        let weight_raw = (weight.abs() * 100.0).round() as u32;
        payload[5..8].copy_from_slice(&[
            (weight_raw >> 16) as u8,
            (weight_raw >> 8) as u8,
            weight_raw as u8,
        ]);
        payload[8] = if flow < 0.0 { 0x2d } else { 0x2b };
        let flow_raw = (flow.abs() * 100.0).round() as u16;
        payload[9..11].copy_from_slice(&[(flow_raw >> 8) as u8, flow_raw as u8]);
        payload[11] = 80;
        let mut frame = vec![0x03, 0x0b];
        frame.extend_from_slice(&payload);
        frame.push(protocol::bookoo_xor(&frame));
        frame
    }
    fn felicita_frame(weight: f64) -> Vec<u8> {
        let digits = format!("{:06}", (weight.abs() * 100.0).round() as u32);
        let mut frame = vec![0x01, 0x02, if weight < 0.0 { 0x2d } else { 0x2b }];
        frame.extend_from_slice(digits.as_bytes());
        frame.extend_from_slice(b" g");
        frame.extend_from_slice(&[0x53, 0x4f, 0x30, 0x22, 145, 0x0d, 0x0a]);
        frame
    }
    fn preflight_machine_only(c: &mut Control) {
        for rtt in [40.0, 42.0, 43.0, 45.0, 180.0] {
            send_next(c);
            complete(c, rtt, 0, &[0, 90, 0, 90, 0, 0]);
        }
    }
    fn feed_scale(c: &mut Control, bytes: &[u8], now: f64) {
        c.apply(&json!({"op":"data","role":"scale","bytes":bytes,"receivedMs":now,"nowMs":now}));
    }
    fn complete_transport_write(c: &mut Control, rtt: f64) {
        let pending = c.pending.as_ref().unwrap();
        let id = pending.id;
        let now = pending.sent.unwrap() + rtt;
        c.apply(&json!({"op":"written","id":id,"nowMs":now}));
    }
    fn start_machine(c: &mut Control) {
        send_next(c);
        complete(c, 20.0, 0, &[0, 90, 0, 90, 0, 0]);
        send_next(c);
        complete(c, 20.0, 2, &[1]);
        send_next(c);
        complete(c, 20.0, 0, &[0, 90, 0, 90, 3, 0]);
        assert_eq!(c.phase(), "extracting");
    }
    #[test]
    fn bookoo_preflights_tare_and_uses_reported_flow() {
        let mut c = Control::new(scale_config("BOOKOO_THEMIS_ULTRA"), 0.0).unwrap();
        preflight_machine_only(&mut c);
        assert_eq!(c.phase(), "preparing");
        assert_eq!(c.summary["preflightRtt"]["scaleQuerySupported"], false);
        assert_eq!(c.summary["preflightRtt"]["scaleSamplesMs"], json!([]));
        assert!(c.summary["preflightRtt"]["scaleQueryRttMs"].is_null());
        assert_eq!(
            c.queue.front().unwrap().bytes,
            protocol::bookoo_command(0x01, 0, 0)
        );
        send_next(&mut c);
        assert_eq!(
            c.pending.as_ref().unwrap().bytes,
            protocol::bookoo_command(0x01, 0, 0)
        );
        complete_transport_write(&mut c, 20.0);
        assert_eq!(c.phase(), "preparing");
        let completed = c.now;
        let mut bad = bookoo_frame(0.0, 0.0);
        bad[19] ^= 1;
        feed_scale(&mut c, &bad, completed);
        assert_eq!(c.phase(), "preparing");
        feed_scale(&mut c, &bookoo_frame(0.0, 0.0), completed + 10.0);
        assert_eq!(c.phase(), "starting");
        start_machine(&mut c);
        for index in 1..=8 {
            c.now += 100.0;
            let now = c.now;
            feed_scale(&mut c, &bookoo_frame(index as f64 * 0.5, 2.0), now);
        }
        let sample = c.samples.last().unwrap();
        assert_eq!(sample.weight_grams, 3.5);
        assert_eq!(sample.reported_flow, Some(2.0));
        assert!(sample.canonical_flow.is_some());
        assert_eq!(c.summary["decisionFlow"], 2.0);
        assert_eq!(c.summary["conditioning"]["mode"], "stabilized");
        assert_eq!(c.summary["conditioning"]["fallback"], true);
        let raw = c.raw.last().unwrap();
        assert_eq!(raw["weightGrams"], 4.0);
    }
    #[test]
    fn felicita_preflights_tare_and_decodes_grams_without_reported_flow() {
        let mut c = Control::new(scale_config("FELICITA_PARALLEL"), 0.0).unwrap();
        preflight_machine_only(&mut c);
        assert_eq!(c.phase(), "preparing");
        assert_eq!(c.summary["preflightRtt"]["scaleQuerySupported"], false);
        assert_eq!(
            c.queue.front().unwrap().bytes,
            protocol::felicita_command(0x54)
        );
        send_next(&mut c);
        assert_eq!(c.pending.as_ref().unwrap().bytes, vec![0x54]);
        complete_transport_write(&mut c, 20.0);
        assert_eq!(c.phase(), "preparing");
        let completed = c.now;
        feed_scale(&mut c, &felicita_frame(0.0), completed + 10.0);
        assert_eq!(c.phase(), "starting");
        start_machine(&mut c);
        for index in 1..=5 {
            c.now += 100.0;
            let now = c.now;
            feed_scale(&mut c, &felicita_frame(index as f64 * 0.5), now);
        }
        let sample = c.samples.last().unwrap();
        assert_eq!(sample.weight_grams, 2.5);
        assert_eq!(sample.reported_flow, None);
        assert!(sample.control_flow.is_some());
        assert_eq!(c.summary["reportedFlowMean"], Value::Null);
    }
    #[test]
    fn unknown_scale_models_remain_rejected() {
        assert_eq!(
            Control::new(scale_config("UNKNOWN_SCALE"), 0.0).err(),
            Some("unsupportedModel".into())
        );
    }
    fn dot_frame(weight: f64, flow: f64) -> Vec<u8> {
        let mut payload = Vec::from(((weight * 10.0_f64).round() as i32).to_be_bytes());
        payload.extend(((flow * 10.0_f64).round() as i16).to_be_bytes());
        payload.extend([0, 0, 0]);
        protocol::scale(1, 1, &payload)
    }
    fn finish_start_after_idle(c: &mut Control) {
        if c.pending.is_none() {
            send_next(c);
        }
        let pending = c.pending.as_ref().unwrap();
        assert_eq!(pending.kind, Kind::BeforeStart);
        let id = pending.id;
        let now = c.now.max(pending.sent.unwrap_or(c.now)) + 10.0;
        c.apply(&json!({"op":"written","id":id,"nowMs":now}));
        reply(c, "machine", 0, &[0, 90, 0, 90, 0, 0], now);
        send_next(c);
        assert_eq!(c.pending.as_ref().unwrap().kind, Kind::Start);
        complete(c, 20.0, 2, &[1]);
        send_next(c);
        assert_eq!(c.pending.as_ref().unwrap().kind, Kind::StartStatus);
        complete(c, 20.0, 0, &[0, 90, 0, 90, 3, 0]);
        assert_eq!(c.phase(), "extracting");
    }
    #[test]
    fn transport_pre_tare_weight_changes_retry_three_times_then_fail_initialization() {
        for model in ["BOOKOO_THEMIS_ULTRA", "FELICITA_PARALLEL", "OLD_DOUBLE"] {
            let frame = |weight: f64| -> Vec<u8> {
                match model {
                    "BOOKOO_THEMIS_ULTRA" => bookoo_frame(weight, 0.0),
                    "FELICITA_PARALLEL" => felicita_frame(weight),
                    _ => {
                        let mut bytes = vec![0];
                        bytes.extend(((weight * 10.0).round() as i32).to_le_bytes());
                        bytes
                    }
                }
            };
            let mut c = Control::new(scale_config(model), 0.0).unwrap();
            preflight_machine_only(&mut c);
            send_next(&mut c);
            for attempt in 0..=MAX_TARE_RETRIES {
                complete_transport_write(&mut c, 20.0);
                // Pre-tare measurements can still arrive after transport completion because these
                // families do not protocol-acknowledge the tare command.
                let stale_at = c.now + 10.0;
                feed_scale(&mut c, &frame(12.5), stale_at);
                if attempt < MAX_TARE_RETRIES {
                    assert_eq!(c.phase(), "preparing", "{model}");
                    assert!(c.summary["reason"].is_null(), "{model}");
                    assert_eq!(c.queue.front().unwrap().kind, Kind::Tare, "{model}");
                    assert_eq!(
                        c.events
                            .iter()
                            .filter(|event| event["type"] == "initializationRetry")
                            .count(),
                        attempt as usize + 1,
                        "{model}"
                    );
                    send_next(&mut c);
                } else {
                    assert_eq!(c.phase(), "fault", "{model}");
                    assert_eq!(c.summary["reason"], "initializationFailed", "{model}");
                    assert!(c.queue.is_empty(), "{model}");
                    assert!(c.pending.is_none(), "{model}");
                    assert!(
                        !c.events.iter().any(|event| event["command"] == "Start"),
                        "{model}"
                    );
                }
            }
        }
    }
    #[test]
    fn transport_tare_recovers_from_a_pre_tare_frame_after_retry() {
        let mut c = Control::new(scale_config("BOOKOO_THEMIS_ULTRA"), 0.0).unwrap();
        preflight_machine_only(&mut c);
        send_next(&mut c);
        complete_transport_write(&mut c, 20.0);
        let completed = c.now;
        feed_scale(&mut c, &bookoo_frame(12.5, 0.0), completed + 10.0);
        assert_eq!(c.phase(), "preparing");
        assert!(c.summary["reason"].is_null());
        send_next(&mut c);
        complete_transport_write(&mut c, 20.0);
        let retried = c.now;
        feed_scale(&mut c, &bookoo_frame(0.0, 0.0), retried + 10.0);
        assert_eq!(c.phase(), "starting");
        assert!(c.summary["reason"].is_null());
    }
    #[test]
    fn dot_shares_the_bounded_post_tare_weight_change_guard() {
        let mut value = config();
        value["scaleModel"] = json!("DOT");
        let mut c = Control::new(value, 0.0).unwrap();
        preflight(&mut c);
        send_next(&mut c);
        complete(&mut c, 20.0, 13, &[1]);
        let retry_at = c.now + 10.0;
        c.now = retry_at;
        feed_scale(&mut c, &dot_frame(12.5, 0.0), retry_at);
        assert_eq!(c.phase(), "preparing");
        assert!(c.summary["reason"].is_null());
        assert_eq!(c.queue.front().unwrap().kind, Kind::Tare);
        send_next(&mut c);
        complete(&mut c, 20.0, 13, &[1]);
        let zero_at = c.now + 10.0;
        c.now = zero_at;
        feed_scale(&mut c, &dot_frame(0.0, 0.0), zero_at);
        assert_eq!(c.phase(), "starting");
        assert!(c.summary["reason"].is_null());

        let mut value = config();
        value["scaleModel"] = json!("DOT");
        let mut c = Control::new(value, 0.0).unwrap();
        preflight(&mut c);
        send_next(&mut c);
        complete(&mut c, 20.0, 13, &[1]);
        for attempt in 0..=MAX_TARE_RETRIES {
            let now = c.now + 10.0;
            c.now = now;
            feed_scale(&mut c, &dot_frame(12.5, 0.0), now);
            if attempt < MAX_TARE_RETRIES {
                assert_eq!(c.phase(), "preparing");
                assert!(c.summary["reason"].is_null());
                assert_eq!(c.queue.front().unwrap().kind, Kind::Tare);
                send_next(&mut c);
                complete(&mut c, 20.0, 13, &[1]);
            } else {
                assert_eq!(c.phase(), "fault");
                assert_eq!(c.summary["reason"], "initializationFailed");
                assert!(c.queue.is_empty());
                assert!(!c.events.iter().any(|e| e["command"] == "Start"));
            }
        }
    }
    #[test]
    fn post_tare_weight_change_retries_three_times_then_fails_initialization() {
        let mut c = new();
        preflight(&mut c);
        send_next(&mut c);
        complete(&mut c, 20.0, 13, &[1]);
        for attempt in 0..=MAX_TARE_RETRIES {
            c.now += 20.0;
            c.weight(1.2, Some(0.0), false, c.now);
            if attempt < MAX_TARE_RETRIES {
                assert_eq!(c.phase(), "preparing");
                assert!(c.summary["reason"].is_null());
                assert_eq!(c.queue.front().unwrap().kind, Kind::Tare);
                send_next(&mut c);
                complete(&mut c, 20.0, 13, &[1]);
            } else {
                assert_eq!(c.phase(), "fault");
                assert_eq!(c.summary["reason"], "initializationFailed");
                assert!(c.queue.is_empty());
                assert!(c.pending.is_none());
                assert!(!c.events.iter().any(|e| e["command"] == "Start"));
                assert_eq!(
                    c.events
                        .iter()
                        .filter(|e| e["type"] == "initializationRetry")
                        .count(),
                    MAX_TARE_RETRIES as usize
                );
            }
        }
    }
    #[test]
    fn post_tare_weight_change_during_starting_retries_tare_without_starting_machine() {
        let mut c = new();
        preflight(&mut c);
        send_next(&mut c);
        complete(&mut c, 20.0, 13, &[1]);
        c.now += 20.0;
        c.weight(0.0, Some(0.0), false, c.now);
        assert_eq!(c.phase(), "starting");
        send_next(&mut c);
        assert_eq!(c.pending.as_ref().unwrap().kind, Kind::BeforeStart);
        c.weight(-0.6, Some(0.0), false, c.now);
        assert_eq!(c.phase(), "starting");
        c.weight(0.5, Some(0.0), false, c.now);
        assert_eq!(c.phase(), "starting");
        assert!(c.summary["reason"].is_null());
        assert!(c.retry_tare_after_pending);
        assert_eq!(c.pending.as_ref().unwrap().kind, Kind::BeforeStart);
        assert!(c.queue.is_empty());
        assert_eq!(
            c.events
                .iter()
                .filter(|e| e["type"] == "initializationRetry")
                .count(),
            1
        );
        complete(&mut c, 20.0, 0, &[0, 90, 0, 90, 0, 0]);
        assert_eq!(c.phase(), "preparing");
        assert!(c.summary["reason"].is_null());
        assert!(c.pending.is_none());
        assert_eq!(c.queue.front().unwrap().kind, Kind::Tare);
        assert!(!c.events.iter().any(|e| e["command"] == "Start"));
    }
    #[test]
    fn idle_noise_classifies_stabilized_and_conditions_weights() {
        let mut c = Control::new(scale_config("BOOKOO_THEMIS_ULTRA"), 0.0).unwrap();
        preflight_machine_only(&mut c);
        send_next(&mut c);
        complete_transport_write(&mut c, 20.0);
        let completed = c.now;
        feed_scale(&mut c, &bookoo_frame(0.0, 0.0), completed + 10.0);
        assert_eq!(c.phase(), "starting");
        for index in 0..12 {
            let now = c.now + 100.0;
            let offset = if index % 2 == 0 { 0.02 } else { -0.02 };
            feed_scale(&mut c, &bookoo_frame(offset, 0.1), now);
        }
        let diagnostics = &c.summary["conditioning"];
        assert_eq!(diagnostics["mode"], "stabilized");
        assert_eq!(diagnostics["source"], "idle");
        assert_eq!(diagnostics["fallback"], false);
        assert!(
            diagnostics["idleMetrics"]["alignmentRatio"]
                .as_f64()
                .unwrap()
                < 1.0
        );
        assert!(
            diagnostics["parameters"]["hysteresisGrams"]
                .as_f64()
                .unwrap()
                < 0.05
        );
        assert!(
            diagnostics["parameters"]["confirmationSamples"]
                .as_u64()
                .unwrap()
                <= 2
        );
        finish_start_after_idle(&mut c);
        for index in 1..=8 {
            let now = c.now + 100.0;
            feed_scale(&mut c, &bookoo_frame(index as f64 * 0.5, 2.0), now);
        }
        assert_eq!(c.summary["conditioning"]["locked"], true);
        let sample = c.samples.last().unwrap();
        assert_ne!(sample.weight_grams, 4.0);
        assert_eq!(sample.reported_flow, Some(2.0));
        assert!(sample.canonical_flow.is_some());
        assert_eq!(c.raw.last().unwrap()["weightGrams"], 4.0);
        assert_ne!(c.raw.last().unwrap()["weightGrams"], sample.weight_grams);
    }
    #[test]
    fn clean_idle_dot_stream_uses_passthrough_and_ignores_reported_flow_for_decisions() {
        let mut c = new();
        preflight(&mut c);
        send_next(&mut c);
        complete(&mut c, 20.0, 13, &[1]);
        c.now += 20.0;
        c.weight(0.0, Some(0.0), false, c.now);
        assert_eq!(c.phase(), "starting");
        for index in 0..12 {
            let now = c.now + 100.0;
            feed_scale(&mut c, &dot_frame(0.0, 4.0), now);
            assert_eq!(c.phase(), "starting", "idle sample {index}");
        }
        let diagnostics = &c.summary["conditioning"];
        assert_eq!(diagnostics["mode"], "passthrough");
        assert_eq!(diagnostics["source"], "idle");
        assert_eq!(diagnostics["fallback"], false);
        finish_start_after_idle(&mut c);
        assert_eq!(c.summary["conditioning"]["locked"], true);
        for (index, weight) in [
            0.0, 0.5, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0,
        ]
        .into_iter()
        .enumerate()
        {
            let now = c.now + 100.0;
            feed_scale(&mut c, &dot_frame(weight, 4.0), now);
            assert_eq!(c.phase(), "extracting", "sample {index}");
        }
        let sample = c.samples.last().unwrap();
        assert_eq!(sample.weight_grams, 1.0);
        assert_eq!(sample.reported_flow, Some(4.0));
        assert_eq!(sample.canonical_flow, Some(0.0));
        assert_eq!(c.summary["canonicalFlow"], 0.0);
        assert_eq!(c.summary["conditioning"]["source"], "idle");
    }
    #[test]
    fn missing_canonical_flow_does_not_advance_settling() {
        let mut c = new();
        startup(&mut c);
        c.stop("manual");
        confirm_stop(&mut c);
        for _ in 0..20 {
            c.now += 100.0;
            c.weight(0.0, Some(0.0), false, c.now);
        }
        assert_eq!(c.phase(), "settling");
        c.now += 1400.0;
        c.weight(0.0, Some(0.0), false, c.now);
        assert_eq!(c.phase(), "settling");
        assert_eq!(c.summary["canonicalFlow"], Value::Null);
        assert!(
            c.summary["conditioning"]["flow"]["missingCount"]
                .as_u64()
                .unwrap()
                >= 1
        );
        for _ in 0..40 {
            c.now += 100.0;
            c.weight(0.0, Some(0.0), false, c.now);
            if c.phase() == "completed" {
                break;
            }
        }
        assert_eq!(c.phase(), "completed");
        assert_eq!(c.summary["finalGrams"], 0.0);
    }
}
