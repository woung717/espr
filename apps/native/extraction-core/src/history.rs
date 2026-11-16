use crate::math::{Model, project_features};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

fn catalog_path(directory: &Path) -> PathBuf {
    directory.join("models/state.json")
}
fn catalog(directory: &Path) -> Result<Option<Value>, String> {
    let path = catalog_path(directory);
    if !path.exists() {
        return Ok(None);
    }
    let value: Value = serde_json::from_slice(&fs::read(path).map_err(|_| "storageFailed")?)
        .map_err(|_| "storageFailed")?;
    if value["version"] != 1 || !value["models"].is_object() {
        return Err("storageFailed".into());
    }
    Ok(Some(value))
}
fn save(directory: &Path, value: &Value) -> Result<(), String> {
    let path = catalog_path(directory);
    let temporary = path.with_extension("tmp");
    fs::create_dir_all(path.parent().unwrap()).map_err(|_| "storageFailed")?;
    let mut file = fs::File::create(&temporary).map_err(|_| "storageFailed")?;
    file.write_all(value.to_string().as_bytes())
        .map_err(|_| "storageFailed")?;
    file.sync_all().map_err(|_| "storageFailed")?;
    fs::rename(temporary, path).map_err(|_| "storageFailed")?;
    Ok(())
}
fn native_records(directory: &Path) -> Result<Vec<Value>, String> {
    if !directory.exists() {
        return Ok(vec![]);
    }
    let mut records = vec![];
    for entry in fs::read_dir(directory).map_err(|_| "storageFailed")? {
        let path = entry.map_err(|_| "storageFailed")?.path();
        if path.extension().is_none_or(|v| v != "json") {
            continue;
        }
        let bytes = fs::read(path).map_err(|_| "storageFailed")?;
        if let Ok(record) = serde_json::from_slice::<Value>(&bytes)
            && record["summary"]["id"].is_string()
        {
            records.push(record);
        }
    }
    records.sort_by(|a, b| {
        (
            a["summary"]["startedAt"].as_str(),
            a["summary"]["id"].as_str(),
        )
            .cmp(&(
                b["summary"]["startedAt"].as_str(),
                b["summary"]["id"].as_str(),
            ))
    });
    Ok(records)
}
fn snapshot(records: &[Value], seeds: &Value) -> Value {
    let mut models = seeds.as_object().cloned().unwrap_or_default();
    for record in records {
        if let Some(key) = record["summary"]["modelKey"].as_str()
            && record["trainedModel"].is_object()
        {
            models.insert(key.into(), json!(Model::load(&record["trainedModel"])));
        }
    }
    json!({"version":1,"models":models,"seenShotIds":records.iter().map(|r| r["summary"]["id"].clone()).collect::<Vec<_>>()})
}
/// Reuse exactly the live controller's eligibility/label rule; never reconstruct decision features
/// from later samples or seed a rebuild from already-trained coefficients.
pub fn retain_history(summary: &Value) -> bool {
    if summary["manuallySaved"] == true && summary["phase"] == "fault" {
        return true;
    }
    if summary["phase"] != "completed" {
        return false;
    }
    if !summary["source"].is_object()
        && (summary["stopConfirmed"] != true
            || !matches!(summary["reason"].as_str(), Some("target" | "manual")))
    {
        return false;
    }
    let duration = if let (Some(start), Some(stop)) = (
        summary["extractionStartedAtMs"].as_f64(),
        summary["stopElapsedMs"].as_f64(),
    ) {
        Some(stop - start)
    } else if summary["timingSource"].is_string() {
        None
    } else if summary["mode"] == "hotExtraction" {
        summary["flowStartedAtMs"]
            .as_f64()
            .map(|start| summary["durationMs"].as_f64().unwrap_or(0.0) - start)
    } else {
        summary["extractionDurationMs"]
            .as_f64()
            .or_else(|| summary["durationMs"].as_f64())
    };
    duration.is_some_and(|ms| ms.is_finite() && ms >= 5000.0)
}
pub fn training_example(summary: &Value) -> Option<(Vec<f64>, f64)> {
    let opted_in = summary["includeInRetraining"] == true && summary["manuallySaved"] == true;
    let mut eligibility = summary.clone();
    if opted_in {
        eligibility["phase"] = json!("completed");
        eligibility["reason"] = json!("target");
        eligibility["manuallySaved"] = json!(false);
    }
    if summary["includeInRetraining"] == false
        || (summary["manuallySaved"] == true && !opted_in)
        || !retain_history(&eligibility)
        || (summary["reason"] != "target" && !opted_in)
        || summary["stopConfirmed"] != true
        || summary["isExample"] == true
        || !summary["learningExclusionReason"].is_null()
    {
        return None;
    }
    let final_weight = summary["finalGrams"]
        .as_f64()
        .or_else(|| opted_in.then(|| summary["weightGrams"].as_f64()).flatten())?;
    let target = summary["targetGrams"].as_f64()?;
    let stop_weight = summary["stopWeightGrams"].as_f64()?;
    let stop_flow = summary["stopFlow"].as_f64()?;
    let residual = final_weight - stop_weight;
    if !(1.0..=200.0).contains(&target)
        || stop_weight < 0.0
        || stop_flow < 0.3
        || (final_weight - target).abs() > 10.0
        || residual < 0.0
    {
        return None;
    }
    let features: Vec<f64> = summary["stopFeatures"]
        .as_array()?
        .iter()
        .map(Value::as_f64)
        .collect::<Option<_>>()?;
    let version = u32::try_from(summary["model"]["version"].as_u64()?).ok()?;
    let features = project_features(version, &features)?;
    Some((features, residual))
}
fn rebuild(directory: &Path, legacy: &Value) -> Result<Value, String> {
    let mut by_id = BTreeMap::new();
    for record in legacy
        .as_array()
        .into_iter()
        .flatten()
        .chain(native_records(directory)?.iter())
    {
        if let Some(id) = record["summary"]["id"].as_str() {
            by_id.insert(id.to_string(), record.clone());
        }
    }
    let mut records: Vec<_> = by_id.into_values().collect();
    records.sort_by(|a, b| {
        (
            a["summary"]["startedAt"].as_str(),
            a["summary"]["id"].as_str(),
        )
            .cmp(&(
                b["summary"]["startedAt"].as_str(),
                b["summary"]["id"].as_str(),
            ))
    });
    let mut models: BTreeMap<String, Model> = BTreeMap::new();
    let mut trained = 0;
    for record in &records {
        let summary = &record["summary"];
        if let Some(key) = summary["modelKey"].as_str().filter(|key| !key.is_empty())
            && let Some((x, y)) = training_example(summary)
        {
            let model = models.entry(key.to_string()).or_default();
            *model = model.learn(&x, y);
            trained += 1;
        }
    }
    let result = json!({"trainedShots":trained,"modelCount":models.len(),"excludedShots":records.len()-trained});
    let state = json!({"version":1,"models":models,"seenShotIds":records.iter().map(|r|r["summary"]["id"].clone()).collect::<Vec<_>>(),"rebuild":result});
    save(directory, &state)?;
    Ok(result)
}
fn execute(input: &Value) -> Result<Value, String> {
    let directory = Path::new(input["directory"].as_str().ok_or("invalidSetting")?);
    if !directory.is_absolute() {
        return Err("invalidSetting".into());
    }
    match input["op"].as_str().unwrap_or("") {
        "historyList" => Ok(
            json!({"records":native_records(directory)?.into_iter().rev().filter(|r| retain_history(&r["summary"])).map(|r| r["summary"].clone()).collect::<Vec<_>>()}),
        ),
        "historyModel" => {
            let key = input["modelKey"].as_str().ok_or("invalidSetting")?;
            if let Some(state) = catalog(directory)? {
                return Ok(json!({"model":Model::load(&state["models"][key])}));
            }
            let records = native_records(directory)?;
            let model = records
                .iter()
                .rev()
                .find(|r| r["summary"]["modelKey"] == key && r["trainedModel"].is_object())
                .map(|r| json!(Model::load(&r["trainedModel"])));
            Ok(json!({"model":model}))
        }
        "historySetLearningInclusion" => {
            let path = Path::new(input["recordPath"].as_str().ok_or("invalidSetting")?);
            let included = input["included"].as_bool().ok_or("invalidSetting")?;
            if path.parent() != Some(directory) || path.extension().is_none_or(|v| v != "json") {
                return Err("invalidSetting".into());
            }
            let mut record: Value =
                serde_json::from_slice(&fs::read(path).map_err(|_| "storageFailed")?)
                    .map_err(|_| "storageFailed")?;
            if record["summary"]["manuallySaved"] != true
                || !retain_history(&record["summary"])
                || record["summary"]["isExample"] == true
            {
                return Err("invalidSetting".into());
            }
            record["summary"]["includeInRetraining"] = json!(included);
            if included && training_example(&record["summary"]).is_none() {
                return Err("invalidSetting".into());
            }
            let temporary = path.with_extension("tmp");
            let mut file = fs::File::create(&temporary).map_err(|_| "storageFailed")?;
            file.write_all(record.to_string().as_bytes())
                .map_err(|_| "storageFailed")?;
            file.sync_all().map_err(|_| "storageFailed")?;
            fs::rename(temporary, path).map_err(|_| "storageFailed")?;
            Ok(json!({"record":record}))
        }
        "historySaveFailed" => {
            let mut record = input["record"].clone();
            if record["summary"]["phase"] != "fault"
                || record["summary"]["id"].as_str().is_none_or(str::is_empty)
                || record["samples"].as_array().is_none_or(Vec::is_empty)
            {
                return Err("invalidSetting".into());
            }
            let path = Path::new(input["recordPath"].as_str().ok_or("invalidSetting")?);
            if path.parent() != Some(directory) || path.extension().is_none_or(|v| v != "json") {
                return Err("invalidSetting".into());
            }
            record["summary"]["manuallySaved"] = json!(true);
            record["summary"]["learningApplied"] = json!(false);
            record.as_object_mut().unwrap().remove("trainedModel");
            fs::create_dir_all(directory).map_err(|_| "storageFailed")?;
            let temporary = path.with_extension("tmp");
            let mut file = fs::File::create(&temporary).map_err(|_| "storageFailed")?;
            file.write_all(record.to_string().as_bytes())
                .map_err(|_| "storageFailed")?;
            file.sync_all().map_err(|_| "storageFailed")?;
            fs::rename(temporary, path).map_err(|_| "storageFailed")?;
            Ok(json!({"record":record}))
        }
        "historyRetrain" => rebuild(directory, &input["records"]),
        "historyDelete" => {
            // Snapshot current models before deleting a record that may contain the only copy.
            if catalog(directory)?.is_none() {
                save(
                    directory,
                    &snapshot(&native_records(directory)?, &input["legacyModels"]),
                )?;
            }
            let path = Path::new(input["recordPath"].as_str().ok_or("invalidSetting")?);
            if path.parent() != Some(directory) {
                return Err("invalidSetting".into());
            }
            match fs::remove_file(path) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err("storageFailed".into()),
            }
            Ok(json!({}))
        }
        "historyCommitModel" => {
            let Some(mut state) = catalog(directory)? else {
                return Ok(json!({}));
            };
            let record = &input["record"];
            let summary = &record["summary"];
            let id = summary["id"].as_str().ok_or("invalidSetting")?;
            let seen = state["seenShotIds"]
                .as_array()
                .is_some_and(|ids| ids.iter().any(|v| v == id));
            if !seen && record["trainedModel"].is_object() && training_example(summary).is_some() {
                let key = summary["modelKey"].as_str().ok_or("invalidSetting")?;
                state["models"][key] = json!(Model::load(&record["trainedModel"]));
                if !state["seenShotIds"].is_array() {
                    state["seenShotIds"] = json!([]);
                }
                state["seenShotIds"].as_array_mut().unwrap().push(json!(id));
                save(directory, &state)?;
            }
            Ok(json!({}))
        }
        _ => Err("invalidSetting".into()),
    }
}
/// Called on the host's ordered I/O queue, outside the controller registry lock.
pub fn call(input: &Value) -> Value {
    execute(input).unwrap_or_else(|error| json!({"error":error}))
}
