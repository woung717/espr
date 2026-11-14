use espr_extraction_core::{call, math::Model};
use serde_json::{Value, json};
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
};
static NEXT: AtomicU64 = AtomicU64::new(0);
struct Store(PathBuf);
impl Store {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "espr-history-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
    fn request(&self, op: &str, mut value: Value) -> Value {
        value["op"] = json!(op);
        value["directory"] = json!(self.0);
        call(value)
    }
    fn write(&self, name: &str, record: &Value) {
        fs::write(self.0.join(name), record.to_string()).unwrap();
    }
    fn model(&self, key: &str) -> Value {
        self.request("historyModel", json!({"modelKey":key}))["model"].clone()
    }
}
impl Drop for Store {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn shot(id: &str, key: &str, date: &str, stop: f64) -> Value {
    let mut x = vec![0.0; 32];
    x[0] = 1.0;
    x[1] = 2.0 / 3.0;
    json!({"summary":{"id":id,"modelKey":key,"startedAt":date,"phase":"completed","reason":"target","stopConfirmed":true,"durationMs":20000,"stopFlow":2,"stopWeightGrams":stop,"finalGrams":20,"targetGrams":20,"stopFeatures":x,"model":Model::default()},"samples":[],"events":[{"type":"zeroFlowHeld3000ms"}]})
}
#[test]
fn history_filters_failures_short_shots_and_active_checkpoints_but_preserves_imports() {
    let store = Store::new();
    let good = shot("good", "pair", "2026-01-01", 17.0);
    store.write("good.json", &good);
    for (id, key, value) in [
        ("fault", "phase", json!("fault")),
        ("active", "phase", json!("extracting")),
        ("failed", "reason", json!("startFailed")),
        ("short", "durationMs", json!(4999)),
    ] {
        let mut invalid = good.clone();
        invalid["summary"]["id"] = json!(id);
        invalid["summary"][key] = value;
        store.write(&format!("{id}.json"), &invalid);
    }
    let mut edge = good.clone();
    edge["summary"]["id"] = json!("edge");
    edge["summary"]["extractionStartedAtMs"] = json!(10000);
    edge["summary"]["stopElapsedMs"] = json!(15000);
    store.write("edge.json", &edge);
    let mut short_with_tail = edge.clone();
    short_with_tail["summary"]["id"] = json!("short-with-tail");
    short_with_tail["summary"]["stopElapsedMs"] = json!(14999);
    short_with_tail["summary"]["extractionDurationMs"] = json!(9000);
    store.write("short-with-tail.json", &short_with_tail);
    let mut imported = good.clone();
    imported["summary"]["id"] = json!("imported");
    imported["summary"]["source"] = json!({"app":"Blackmirror"});
    imported["summary"]["stopConfirmed"] = json!(false);
    imported["summary"]["reason"] = Value::Null;
    store.write("imported.json", &imported);
    let result = store.request("historyList", json!({}));
    let mut ids: Vec<_> = result["records"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["id"].as_str().unwrap())
        .collect();
    ids.sort();
    assert_eq!(ids, ["edge", "good", "imported"]);
    assert_eq!(
        store.request("historyRetrain", json!({"records":[]}))["trainedShots"],
        2
    );
}
#[test]
fn rebuild_is_chronological_deduplicated_partitioned_and_repeatable() {
    let store = Store::new();
    let first = shot("first", "pair", "2026-01-01", 16.0);
    let second = shot("second", "pair", "2026-01-02", 17.0);
    let other = shot("other", "other-pair", "2026-01-03", 18.0);
    store.write("first.json", &first);
    let mut stale = first.clone();
    stale["summary"]["isExample"] = json!(true);
    let records = json!([second, stale, other]);
    let result = store.request("historyRetrain", json!({"records":records}));
    assert_eq!(
        result,
        json!({"trainedShots":3,"modelCount":2,"excludedShots":0})
    );
    let x: Vec<f64> = serde_json::from_value(first["summary"]["stopFeatures"].clone()).unwrap();
    let expected = Model::default().learn(&x, 4.0).learn(&x, 3.0);
    let actual: Model = serde_json::from_value(store.model("pair")).unwrap();
    assert_eq!(actual.learned_shots, expected.learned_shots);
    for (a, b) in actual
        .coefficients
        .iter()
        .chain(actual.covariance.iter().flatten())
        .zip(
            expected
                .coefficients
                .iter()
                .chain(expected.covariance.iter().flatten()),
        )
    {
        assert!((a - b).abs() < 1e-10);
    }
    assert_eq!(store.model("other-pair")["learnedShots"], 1);
    let before = store.model("pair");
    store.request("historyRetrain", json!({"records":records}));
    assert_eq!(store.model("pair"), before);
}
#[test]
fn rebuild_excludes_examples_failures_unverified_and_incompatible_features() {
    let store = Store::new();
    let good = shot("good", "pair", "2026-01-01", 17.0);
    let mut records = vec![good.clone()];
    for (i, (key, value)) in [
        ("isExample", json!(true)),
        ("reason", json!("manual")),
        ("stopConfirmed", json!(false)),
        ("phase", json!("fault")),
        ("stopFeatures", json!([1])),
        ("stopFlow", json!(0.1)),
        ("finalGrams", json!(40)),
    ]
    .into_iter()
    .enumerate()
    {
        let mut bad = good.clone();
        bad["summary"]["id"] = json!(format!("bad-{i}"));
        bad["summary"][key] = value;
        records.push(bad);
    }
    let mut old = good.clone();
    old["summary"]["id"] = json!("old");
    old["summary"]["model"]["version"] = json!(5);
    records.push(old);
    for reason in ["weightJump", "excessFlow", "estimatedCorrection"] {
        let mut excluded = good.clone();
        excluded["summary"]["id"] = json!(reason);
        excluded["summary"]["learningExclusionReason"] = json!(reason);
        records.push(excluded);
    }
    assert_eq!(
        store.request("historyRetrain", json!({"records":records})),
        json!({"trainedShots":1,"modelCount":1,"excludedShots":11})
    );
}
#[test]
fn deletion_preserves_current_model_until_explicit_rebuild() {
    let store = Store::new();
    let mut old = shot("old", "pair", "2026-01-01", 17.0);
    let mut latest = shot("latest", "pair", "2026-01-02", 16.0);
    let model = Model {
        learned_shots: 50,
        ..Model::default()
    };
    old["trainedModel"] = json!(Model::default());
    latest["trainedModel"] = json!(model);
    store.write("old.json", &old);
    store.write("latest.json", &latest);
    let result = store.request(
        "historyDelete",
        json!({"recordPath":store.0.join("latest.json"),"legacyModels":{"legacy-pair":model}}),
    );
    assert!(result["error"].is_null());
    assert!(!store.0.join("latest.json").exists());
    assert_eq!(store.model("pair"), json!(model));
    assert_eq!(store.model("legacy-pair"), json!(model));
    store.request("historyRetrain", json!({"records":[]}));
    assert_eq!(store.model("pair")["learnedShots"], 1);
    assert_eq!(store.model("legacy-pair")["learnedShots"], 0);
}
#[test]
fn empty_rebuild_resets_models_and_old_commits_cannot_resurrect_them() {
    let store = Store::new();
    let mut record = shot("one", "pair", "2026-01-01", 17.0);
    let model = Model::default().learn(&vec![0.5; 32], 3.0);
    record["trainedModel"] = json!(model);
    store.write("one.json", &record);
    store.request("historyRetrain", json!({"records":[]}));
    let rebuilt = store.model("pair");
    store.request("historyCommitModel", json!({"record":record}));
    assert_eq!(store.model("pair"), rebuilt);
    store.request(
        "historyDelete",
        json!({"recordPath":store.0.join("one.json")}),
    );
    assert_eq!(
        store.request("historyRetrain", json!({"records":[]})),
        json!({"trainedShots":0,"modelCount":0,"excludedShots":0})
    );
    assert_eq!(store.model("pair"), json!(Model::default()));
}
#[test]
fn new_verified_shot_updates_rebuilt_catalog_once() {
    let store = Store::new();
    store.request("historyRetrain", json!({"records":[]}));
    let mut record = shot("new", "pair", "2026-01-01", 17.0);
    let x: Vec<f64> = serde_json::from_value(record["summary"]["stopFeatures"].clone()).unwrap();
    let model = Model::default().learn(&x, 3.0);
    record["trainedModel"] = json!(model);
    store.request("historyCommitModel", json!({"record":record}));
    assert_eq!(store.model("pair"), json!(model));
    record["trainedModel"] = json!(Model::default());
    store.request("historyCommitModel", json!({"record":record}));
    assert_eq!(store.model("pair"), json!(model));
}
#[test]
fn failed_atomic_rebuild_preserves_the_previous_catalog() {
    let store = Store::new();
    let record = shot("one", "pair", "2026-01-01", 17.0);
    store.request("historyRetrain", json!({"records":[record]}));
    let before = store.model("pair");
    fs::create_dir(store.0.join("models/state.tmp")).unwrap();
    let result = store.request("historyRetrain", json!({"records":[]}));
    assert_eq!(result["error"], "storageFailed");
    assert_eq!(store.model("pair"), before);
}
