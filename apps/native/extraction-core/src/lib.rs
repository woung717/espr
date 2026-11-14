mod control;
mod history;
pub mod math;
pub mod protocol;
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
            })
        })
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if input["op"] == "create" {
        match Control::new(input["config"].clone(), math::num(&input, "nowMs")) {
            Ok(mut c) => {
                registry.next += 1;
                let handle = registry.next;
                let mut result = c.apply(&json!({"op":"tick","nowMs":input["nowMs"]}));
                result["handle"] = json!(handle);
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
    match registry.controls.get_mut(&handle) {
        Some(c) => c.apply(&input),
        None => json!({"error":"invalidHandle"}),
    }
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
