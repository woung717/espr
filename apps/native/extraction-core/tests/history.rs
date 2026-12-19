use espr_extraction_core::{
    call,
    math::{Model, N},
};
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
    let mut x = vec![0.0; N];
    x[0] = 1.0;
    x[1] = 2.0 / 3.0;
    json!({"summary":{"id":id,"modelKey":key,"startedAt":date,"phase":"completed","reason":"target","stopConfirmed":true,"durationMs":20000,"stopFlow":2,"stopWeightGrams":stop,"finalGrams":20,"targetGrams":20,"stopFeatures":x,"model":Model::default()},"samples":[],"events":[{"type":"zeroFlowHeld3000ms"}]})
}
fn assert_model_close(actual: Value, expected: &Model) {
    let actual: Model = serde_json::from_value(actual).unwrap();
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
        assert!((a - b).abs() < 1e-12);
    }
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
    assert_eq!(
        store.model("other-pair")["learnedShots"],
        Model::default().learned_shots + 1
    );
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
    assert_eq!(
        store.model("pair")["learnedShots"],
        Model::default().learned_shots + 1
    );
    assert_eq!(
        store.model("legacy-pair")["learnedShots"],
        Model::default().learned_shots
    );
}
#[test]
fn empty_rebuild_resets_models_and_old_commits_cannot_resurrect_them() {
    let store = Store::new();
    let mut record = shot("one", "pair", "2026-01-01", 17.0);
    let model = Model::default().learn(&[0.5; N], 3.0);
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
    assert_model_close(store.model("pair"), &model);
    record["trainedModel"] = json!(Model::default());
    store.request("historyCommitModel", json!({"record":record}));
    assert_model_close(store.model("pair"), &model);
}

#[test]
fn legacy_history_replays_canonical_flow_and_old_catalogs_reset() {
    let store = Store::new();
    let mut record = shot("legacy", "pair", "2026-01-01", 17.0);
    let current_x: Vec<f64> =
        serde_json::from_value(record["summary"]["stopFeatures"].clone()).unwrap();
    let keep = [0, 1, 3, 5, 6, 10, 21, 22, 23, 25, 2, 9, 24];
    let mut old_x = vec![0.0; 30];
    for (i, &old_i) in keep.iter().enumerate() {
        old_x[old_i] = current_x[i];
    }
    old_x[1] = 4.0 / 3.0;
    let legacy_model = json!({
        "version":7,
        "coefficients":vec![0.1;30],
        "covariance":(0..30).map(|i| (0..30).map(|j| if i == j {0.5} else {0.0}).collect::<Vec<_>>()).collect::<Vec<_>>(),
        "learnedShots":5
    });
    record["summary"]["model"] = legacy_model.clone();
    record["summary"]["stopFeatures"] = json!(old_x);
    record["summary"]["extractionStartedAtMs"] = json!(10000);
    record["summary"]["stopElapsedMs"] = json!(20000);
    record["trainedModel"] = legacy_model.clone();
    record["samples"] = json!([
        {"elapsedMs":17000,"weightGrams":16.0,"reportedFlow":3.0,"controlFlow":4.0,"predictedFinalGrams":null},
        {"elapsedMs":17500,"weightGrams":16.2,"reportedFlow":3.0,"controlFlow":4.0,"predictedFinalGrams":null},
        {"elapsedMs":18000,"weightGrams":16.4,"reportedFlow":3.0,"controlFlow":4.0,"predictedFinalGrams":null},
        {"elapsedMs":18500,"weightGrams":16.6,"reportedFlow":3.0,"controlFlow":4.0,"predictedFinalGrams":null},
        {"elapsedMs":19000,"weightGrams":16.8,"reportedFlow":3.0,"controlFlow":4.0,"predictedFinalGrams":null},
        {"elapsedMs":19500,"weightGrams":17.0,"reportedFlow":3.0,"controlFlow":4.0,"predictedFinalGrams":null},
        {"elapsedMs":19900,"weightGrams":17.2,"reportedFlow":3.0,"controlFlow":4.0,"predictedFinalGrams":null}
    ]);
    store.write("legacy.json", &record);
    let original = fs::read(store.0.join("legacy.json")).unwrap();

    // Schema 7 changed both coordinates and the flow input; its learned catalog model resets.
    assert_eq!(store.model("pair"), json!(Model::default()));
    fs::create_dir_all(store.0.join("models")).unwrap();
    fs::write(
        store.0.join("models/state.json"),
        json!({"version":1,"models":{"pair":legacy_model},"seenShotIds":["legacy"]}).to_string(),
    )
    .unwrap();
    assert_eq!(store.model("pair"), json!(Model::default()));

    // Retraining replays the old record on the schema-10 coordinates with canonical flow, not
    // the old reported/control-flow coordinates.
    assert_eq!(
        store.request("historyRetrain", json!({"records":[]}))["trainedShots"],
        1
    );
    let mut expected_x = current_x;
    expected_x[1] = 0.4 / 3.0;
    let expected = Model::default().learn(&expected_x, 3.0);
    assert_model_close(store.model("pair"), &expected);
    assert_eq!(fs::read(store.0.join("legacy.json")).unwrap(), original);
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

#[test]
fn manually_saved_failure_survives_reload_without_training_or_model_changes() {
    let store = Store::new();
    let mut record = shot("failure", "pair", "2026-11-15", 17.0);
    record["summary"]["phase"] = json!("fault");
    record["summary"]["reason"] = json!("invalidSample");
    record["summary"]["durationMs"] = json!(1000);
    record["samples"] = json!([{"elapsedMs":1000,"weightGrams":10}]);
    record["trainedModel"] = json!(Model::default());
    let path = store.0.join("failure.json");
    assert!(!path.exists());
    let saved = store.request(
        "historySaveFailed",
        json!({"recordPath":path,"record":record}),
    );
    assert!(saved["error"].is_null(), "{saved}");
    assert_eq!(saved["record"]["summary"]["manuallySaved"], true);
    assert_eq!(saved["record"]["summary"]["learningApplied"], false);
    assert!(saved["record"]["trainedModel"].is_null());
    let persisted: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(persisted, saved["record"]);
    assert_eq!(
        store.request("historyList", json!({}))["records"][0]["id"],
        "failure"
    );
    assert!(!store.0.join("models/state.json").exists());
    let rebuilt = store.request("historyRetrain", json!({"records":[]}));
    assert_eq!(rebuilt["trainedShots"], 0);
    assert_eq!(rebuilt["excludedShots"], 1);
    record["summary"]["phase"] = json!("extracting");
    assert_eq!(
        store.request(
            "historySaveFailed",
            json!({"recordPath":path,"record":record})
        )["error"],
        "invalidSetting"
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(&path).unwrap()).unwrap(),
        persisted
    );
}

#[test]
fn saved_failure_inclusion_is_persisted_and_only_changes_models_on_retrain() {
    let store = Store::new();
    let good = shot("good", "pair", "2026-01-01", 17.0);
    let mut failed = shot("failed", "pair", "2026-01-02", 16.0);
    failed["summary"]["phase"] = json!("fault");
    failed["summary"]["reason"] = json!("timeLimit");
    failed["summary"]["manuallySaved"] = json!(true);
    failed["summary"]["finalGrams"] = Value::Null;
    failed["summary"]["weightGrams"] = json!(19.8);
    store.write("good.json", &good);
    store.write("failed.json", &failed);
    assert_eq!(
        store.request("historyRetrain", json!({"records":[]}))["trainedShots"],
        1
    );
    let before = store.model("pair");
    let input = json!({"recordPath":store.0.join("failed.json"),"included":true});
    let enabled = store.request("historySetLearningInclusion", input.clone());
    assert_eq!(enabled["record"]["summary"]["includeInRetraining"], true);
    assert_eq!(enabled["record"]["summary"]["phase"], "fault");
    assert_eq!(enabled["record"]["summary"]["reason"], "timeLimit");
    assert_eq!(store.model("pair"), before);
    assert_eq!(
        store.request("historyList", json!({}))["records"][0]["includeInRetraining"],
        true
    );
    assert_eq!(
        store.request("historyRetrain", json!({"records":[]}))["trainedShots"],
        2
    );
    let x: Vec<f64> = serde_json::from_value(good["summary"]["stopFeatures"].clone()).unwrap();
    let actual: Model = serde_json::from_value(store.model("pair")).unwrap();
    let expected = Model::default().learn(&x, 3.0).learn(&x, 19.8 - 16.0);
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
        assert!((a - b).abs() < 1e-12);
    }
    assert_eq!(
        store.request("historyRetrain", json!({"records":[]}))["trainedShots"],
        2
    );
    store.request(
        "historySetLearningInclusion",
        json!({"included":false,"recordPath":store.0.join("failed.json")}),
    );
    assert_eq!(
        store.model("pair")["learnedShots"],
        Model::default().learned_shots + 2
    );
    assert_eq!(
        store.request("historyRetrain", json!({"records":[]}))["trainedShots"],
        1
    );
    assert_eq!(store.model("pair"), before);
}

#[test]
fn unconfirmed_stop_opt_in_trains_only_after_explicit_retrain() {
    let store = Store::new();
    let good = shot("good", "pair", "2026-01-01", 17.0);
    let mut failed = shot("failed", "pair", "2026-01-02", 16.0);
    failed["summary"]["phase"] = json!("fault");
    failed["summary"]["reason"] = json!("stopUnconfirmed");
    failed["summary"]["stopConfirmed"] = json!(false);
    failed["summary"]["manuallySaved"] = json!(true);
    failed["summary"]["finalGrams"] = Value::Null;
    failed["summary"]["weightGrams"] = json!(19.8);
    failed["summary"]["extractionStartedAtMs"] = json!(10000);
    failed["summary"]["stopElapsedMs"] = json!(20000);
    store.write("good.json", &good);
    store.write("failed.json", &failed);

    // No automatic training: without the explicit opt-in only the completed shot counts.
    assert_eq!(
        store.request("historyRetrain", json!({"records":[]}))["trainedShots"],
        1
    );
    let before = store.model("pair");

    let enabled = store.request(
        "historySetLearningInclusion",
        json!({"recordPath":store.0.join("failed.json"),"included":true}),
    );
    assert_eq!(enabled["record"]["summary"]["includeInRetraining"], true);
    assert_eq!(enabled["record"]["summary"]["phase"], "fault");
    assert_eq!(enabled["record"]["summary"]["reason"], "stopUnconfirmed");
    assert_eq!(enabled["record"]["summary"]["stopConfirmed"], false);
    assert_eq!(store.model("pair"), before);

    // The manual retrain uses the filled final weight, but the record keeps its failure state.
    assert_eq!(
        store.request("historyRetrain", json!({"records":[]}))["trainedShots"],
        2
    );
    let x: Vec<f64> = serde_json::from_value(good["summary"]["stopFeatures"].clone()).unwrap();
    let actual: Model = serde_json::from_value(store.model("pair")).unwrap();
    let expected = Model::default().learn(&x, 3.0).learn(&x, 19.8 - 16.0);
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
        assert!((a - b).abs() < 1e-12);
    }

    // Explicit opt-out returns to the automatic exclusion behavior.
    store.request(
        "historySetLearningInclusion",
        json!({"included":false,"recordPath":store.0.join("failed.json")}),
    );
    assert_eq!(
        store.request("historyRetrain", json!({"records":[]}))["trainedShots"],
        1
    );
    assert_eq!(store.model("pair"), before);
}

#[test]
fn completed_target_inclusion_preference_controls_retraining() {
    let store = Store::new();
    let first = shot("first", "pair", "2026-01-01", 16.0);
    let second = shot("second", "pair", "2026-01-02", 17.0);
    store.write("first.json", &first);
    store.write("second.json", &second);
    assert_eq!(
        store.request("historyRetrain", json!({"records":[]}))["trainedShots"],
        2
    );
    let both = store.model("pair");

    let disabled = store.request(
        "historySetLearningInclusion",
        json!({"recordPath":store.0.join("second.json"),"included":false}),
    );
    assert_eq!(disabled["record"]["summary"]["includeInRetraining"], false);
    assert_eq!(disabled["record"]["summary"]["phase"], "completed");
    assert_eq!(store.model("pair"), both);
    assert_eq!(
        store.request("historyRetrain", json!({"records":[]}))["trainedShots"],
        1
    );
    let x: Vec<f64> = serde_json::from_value(first["summary"]["stopFeatures"].clone()).unwrap();
    let one = Model::default().learn(&x, 4.0);
    let actual: Model = serde_json::from_value(store.model("pair")).unwrap();
    assert_eq!(actual.learned_shots, one.learned_shots);
    for (a, b) in actual
        .coefficients
        .iter()
        .chain(actual.covariance.iter().flatten())
        .zip(
            one.coefficients
                .iter()
                .chain(one.covariance.iter().flatten()),
        )
    {
        assert!((a - b).abs() < 1e-12);
    }

    let enabled = store.request(
        "historySetLearningInclusion",
        json!({"recordPath":store.0.join("second.json"),"included":true}),
    );
    assert_eq!(enabled["record"]["summary"]["includeInRetraining"], true);
    assert_eq!(
        store.request("historyRetrain", json!({"records":[]}))["trainedShots"],
        2
    );
    assert_eq!(store.model("pair"), both);
}

#[test]
fn unconfirmed_stop_opt_in_still_requires_a_usable_tail() {
    let store = Store::new();
    let mut record = shot("failed", "pair", "2026-01-01", 16.0);
    record["summary"]["phase"] = json!("fault");
    record["summary"]["reason"] = json!("stopUnconfirmed");
    record["summary"]["stopConfirmed"] = json!(false);
    record["summary"]["manuallySaved"] = json!(true);
    record["summary"]["finalGrams"] = Value::Null;
    record["summary"]["weightGrams"] = Value::Null;
    record["summary"]["extractionStartedAtMs"] = json!(10000);
    record["summary"]["stopElapsedMs"] = json!(20000);
    store.write("failed.json", &record);
    assert_eq!(
        store.request(
            "historySetLearningInclusion",
            json!({"recordPath":store.0.join("failed.json"),"included":true})
        )["error"],
        "invalidSetting"
    );

    // A filled final weight is still rejected when the stop-to-end window is too short.
    record["summary"]["weightGrams"] = json!(19.8);
    record["summary"]["extractionStartedAtMs"] = json!(15001);
    store.write("failed.json", &record);
    assert_eq!(
        store.request(
            "historySetLearningInclusion",
            json!({"recordPath":store.0.join("failed.json"),"included":true})
        )["error"],
        "invalidSetting"
    );
}

#[test]
fn any_manually_saved_failure_can_opt_in_without_verified_stop() {
    let store = Store::new();
    let good = shot("good", "pair", "2026-01-01", 17.0);
    let mut failed = shot("failed", "pair", "2026-01-02", 16.0);
    failed["summary"]["phase"] = json!("fault");
    failed["summary"]["reason"] = json!("timeLimit");
    failed["summary"]["stopConfirmed"] = json!(false);
    failed["summary"]["manuallySaved"] = json!(true);
    failed["summary"]["finalGrams"] = Value::Null;
    failed["summary"]["weightGrams"] = json!(19.8);
    failed["summary"]["extractionStartedAtMs"] = json!(10000);
    failed["summary"]["stopElapsedMs"] = json!(20000);
    store.write("good.json", &good);
    store.write("failed.json", &failed);

    assert_eq!(
        store.request("historyRetrain", json!({"records":[]}))["trainedShots"],
        1
    );
    let enabled = store.request(
        "historySetLearningInclusion",
        json!({"recordPath":store.0.join("failed.json"),"included":true}),
    );
    assert_eq!(enabled["record"]["summary"]["includeInRetraining"], true);
    assert_eq!(enabled["record"]["summary"]["phase"], "fault");
    assert_eq!(enabled["record"]["summary"]["reason"], "timeLimit");
    assert_eq!(enabled["record"]["summary"]["stopConfirmed"], false);
    assert_eq!(
        store.request("historyRetrain", json!({"records":[]}))["trainedShots"],
        2
    );
}

#[test]
fn failure_opt_in_preserves_measurement_and_stop_eligibility_checks() {
    let store = Store::new();
    for (key, value) in [
        ("stopFeatures", json!([1])),
        ("stopFlow", json!(0.1)),
        ("learningExclusionReason", json!("weightJump")),
        ("extractionStartedAtMs", json!(16000)),
    ] {
        let mut record = shot("failed", "pair", "2026-01-01", 17.0);
        record["summary"]["phase"] = json!("fault");
        record["summary"]["reason"] = json!("timeLimit");
        record["summary"]["manuallySaved"] = json!(true);
        record["summary"]["stopElapsedMs"] = json!(20000);
        record["summary"][key] = value;
        store.write("failed.json", &record);
        let before = fs::read(store.0.join("failed.json")).unwrap();
        assert_eq!(
            store.request(
                "historySetLearningInclusion",
                json!({"recordPath":store.0.join("failed.json"),"included":true})
            )["error"],
            "invalidSetting"
        );
        assert_eq!(fs::read(store.0.join("failed.json")).unwrap(), before);
        record["summary"]["includeInRetraining"] = json!(true);
        store.write("failed.json", &record);
        assert_eq!(
            store.request("historyRetrain", json!({"records":[]}))["trainedShots"],
            0
        );
    }
    assert_eq!(
        store.request(
            "historySetLearningInclusion",
            json!({"recordPath":store.0.join("../other.json"),"included":true})
        )["error"],
        "invalidSetting"
    );
}

#[test]
fn unreadable_record_surfaces_storage_failure_without_replacing_the_catalog() {
    let store = Store::new();
    store.write("good.json", &shot("good", "pair", "2026-01-01", 17.0));
    let built = store.request("historyRetrain", json!({"records":[]}));
    assert_eq!(built["trainedShots"], 1);
    let catalog = store.0.join("models/state.json");
    let before = fs::read_to_string(&catalog).unwrap();
    fs::write(store.0.join("broken.json"), "{not-json").unwrap();

    assert_eq!(
        store.request("historyList", json!({}))["error"],
        "storageFailed"
    );
    assert_eq!(
        store.request("historyRetrain", json!({"records":[]}))["error"],
        "storageFailed"
    );
    assert_eq!(fs::read_to_string(catalog).unwrap(), before);
}
