pub mod conditioning;
mod control;
mod history;
pub mod math;
pub mod protocol;
use conditioning::ConditioningDecision;
use control::Control;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    ffi::{CStr, CString, c_char},
    panic::{AssertUnwindSafe, catch_unwind},
    sync::{Mutex, OnceLock},
};
struct Registry {
    next: u64,
    controls: HashMap<u64, Control>,
    conditioning: HashMap<String, ConditioningDecision>,
}
fn conditioning_key(config: &Value) -> String {
    json!([
        config["scaleId"],
        config["scaleToken"],
        config["scaleModel"],
        config["sensor"],
        config["unit"],
        config
            .get("felicitaPrecision")
            .cloned()
            .unwrap_or(Value::Null),
    ])
    .to_string()
}
static REGISTRY: OnceLock<Mutex<Registry>> = OnceLock::new();
pub fn call(input: Value) -> Value {
    if input["op"]
        .as_str()
        .is_some_and(|op| op.starts_with("history"))
    {
        return history::call(&input);
    }
    let mut registry = REGISTRY
        .get_or_init(|| {
            Mutex::new(Registry {
                next: 0,
                controls: HashMap::new(),
                conditioning: HashMap::new(),
            })
        })
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if input["op"] == "create" {
        let key = conditioning_key(&input["config"]);
        let cached = registry.conditioning.get(&key).cloned();
        match Control::new_with_conditioning(
            input["config"].clone(),
            math::num(&input, "nowMs"),
            cached,
        ) {
            Ok(mut c) => {
                registry.next += 1;
                let handle = registry.next;
                let mut result = c.apply(&json!({"op":"tick","nowMs":input["nowMs"]}));
                result["handle"] = json!(handle);
                if let Some(decision) = c.classified_conditioning_decision() {
                    if registry.conditioning.len() >= 64
                        && !registry.conditioning.contains_key(&key)
                    {
                        registry.conditioning.clear();
                    }
                    registry.conditioning.insert(key, decision);
                }
                registry.controls.insert(handle, c);
                return result;
            }
            Err(error) => return json!({"error":error}),
        }
    }
    let handle = input["handle"].as_u64().unwrap_or(0);
    if input["op"] == "release" {
        if registry.controls.get(&handle).is_some_and(Control::active) {
            return json!({"error":"operationActive"});
        }
        registry.controls.remove(&handle);
        return json!({});
    }
    let updated = match registry.controls.get_mut(&handle) {
        Some(c) => {
            let result = c.apply(&input);
            let key = conditioning_key(&c.config);
            let decision = c.classified_conditioning_decision();
            (result, key, decision)
        }
        None => return json!({"error":"invalidHandle"}),
    };
    let (result, key, decision) = updated;
    if let Some(decision) = decision {
        if registry.conditioning.len() >= 64 && !registry.conditioning.contains_key(&key) {
            registry.conditioning.clear();
        }
        registry.conditioning.insert(key, decision);
    }
    result
}
/// Every call and returned allocation belongs to the C ABI; panics never unwind into a host.
/// # Safety
/// `input` must be a valid NUL-terminated UTF-8 string for the duration of this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn espr_core_call(input: *const c_char) -> *mut c_char {
    let result = catch_unwind(AssertUnwindSafe(|| {
        if input.is_null() {
            return json!({"error":"invalidInput"});
        }
        let bytes = unsafe { CStr::from_ptr(input) }.to_bytes();
        match serde_json::from_slice(bytes) {
            Ok(value) => call(value),
            Err(_) => json!({"error":"invalidInput"}),
        }
    }))
    .unwrap_or_else(|_| json!({"error":"corePanic"}));
    CString::new(result.to_string()).unwrap().into_raw()
}
/// # Safety
/// `value` must be returned by `espr_core_call`, and freed exactly once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn espr_core_free(value: *mut c_char) {
    if !value.is_null() {
        drop(unsafe { CString::from_raw(value) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::conditioning::{ConditioningDecision, ConditioningMode, StabilizedParams};

    fn config(unit: &str) -> Value {
        json!({
            "id": "cache-test",
            "startedAt": "2026-12-19T00:00:00Z",
            "machineId": "machine",
            "scaleId": "scale",
            "machineToken": "m1",
            "scaleToken": "s-connection-1",
            "modelKey": "pair",
            "machineModel": "PCM03",
            "scaleModel": "BOOKOO_THEMIS_ULTRA",
            "unit": unit,
            "mode": "onlyExtraction",
            "doseGrams": 18,
            "targetGrams": 36
        })
    }

    #[test]
    fn cached_connection_conditioning_is_reused_and_keyed_by_scale_identity_and_unit() {
        let cfg = config("g");
        let key = conditioning_key(&cfg);
        {
            let mut registry = REGISTRY
                .get_or_init(|| {
                    Mutex::new(Registry {
                        next: 0,
                        controls: HashMap::new(),
                        conditioning: HashMap::new(),
                    })
                })
                .lock()
                .unwrap();
            registry.conditioning.insert(
                key.clone(),
                ConditioningDecision {
                    mode: ConditioningMode::Stabilized,
                    source: "idle".into(),
                    fallback: false,
                    metrics: None,
                    params: Some(StabilizedParams::default()),
                },
            );
        }
        let created = call(json!({"op": "create", "config": cfg.clone(), "nowMs": 0}));
        assert!(created["error"].is_null(), "{created}");
        assert_eq!(created["state"]["conditioning"]["mode"], "stabilized");
        assert_eq!(created["state"]["conditioning"]["source"], "idle");
        assert_eq!(created["state"]["conditioning"]["fallback"], false);
        let handle = created["handle"].as_u64().unwrap();
        call(json!({"op": "stop", "handle": handle, "reason": "manual", "nowMs": 1}));
        call(json!({"op": "release", "handle": handle, "nowMs": 2}));

        let other_unit = call(json!({"op": "create", "config": config("oz"), "nowMs": 0}));
        assert!(other_unit["error"].is_null(), "{other_unit}");
        assert_eq!(other_unit["state"]["conditioning"]["mode"], "unknown");
        assert_eq!(other_unit["state"]["conditioning"]["source"], "pending");
        let handle = other_unit["handle"].as_u64().unwrap();
        call(json!({"op": "stop", "handle": handle, "reason": "manual", "nowMs": 1}));
        call(json!({"op": "release", "handle": handle, "nowMs": 2}));
        REGISTRY
            .get()
            .unwrap()
            .lock()
            .unwrap()
            .conditioning
            .remove(&key);
    }

    #[test]
    fn fallback_during_a_shot_does_not_populate_the_connection_cache() {
        let mut cfg = config("g");
        cfg["scaleToken"] = json!("s-unclassified");
        let created = call(json!({"op": "create", "config": cfg.clone(), "nowMs": 0}));
        assert!(created["error"].is_null(), "{created}");
        assert_eq!(created["state"]["conditioning"]["mode"], "unknown");
        let handle = created["handle"].as_u64().unwrap();
        call(json!({"op": "stop", "handle": handle, "reason": "manual", "nowMs": 1}));
        call(json!({"op": "release", "handle": handle, "nowMs": 2}));
        let registry = REGISTRY.get().unwrap().lock().unwrap();
        assert!(!registry.conditioning.contains_key(&conditioning_key(&cfg)));
    }
}
