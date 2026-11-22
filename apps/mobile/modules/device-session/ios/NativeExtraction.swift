import CryptoKit
import EsprControlFFI
import Foundation

/// No React/JS dependency: native receive, Rust processing and native writes share one serial
/// queue.
final class NativeExtraction {
    typealias Completion = (String?) -> Void
    private let queue: DispatchQueue
    private let io = DispatchQueue(label: "com.espr.extraction-storage", qos: .utility)
    private let directory: URL
    private let send: (String, String, [UInt8], @escaping Completion) -> Void
    private let changed: ([String: Any]) -> Void
    private var handle: UInt64 = 0
    private var config: [String: Any] = [:]
    private var active = false
    private var maintaining = false
    private var generation = 0
    private var current: [String: Any] = [:]
    private var lastRecord: [String: Any]?
    private var timer: DispatchSourceTimer?
    private var waiters: [Completion] = []
    init(
        queue: DispatchQueue,
        directory: URL,
        send: @escaping (String, String, [UInt8], @escaping Completion) -> Void,
        changed: @escaping ([String: Any]) -> Void
    ) {
        self.queue = queue; self.directory = directory; self.send = send; self.changed = changed
    }

    private var now: Double {
        ProcessInfo.processInfo.systemUptime * 1000
    }

    private func encode(_ value: Any) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: value), let text = String(
            data: data,
            encoding: .utf8
        ) else { return "{}" }; return text
    }

    private func call(_ input: [String: Any]) -> [String: Any] {
        let output = encode(input).withCString { espr_core_call($0) }
        guard let output else { return ["error": "corePanic"] }
        defer { espr_core_free(output) }
        return (try? JSONSerialization
            .jsonObject(with: Data(String(cString: output).utf8))) as? [String: Any] ??
            ["error": "corePanic"]
    }

    func owns(_ id: String, _ token: String) -> Bool {
        active &&
            ((config["machineId"] as? String == id && config["machineToken"] as? String == token) ||
                (config["scaleId"] as? String == id && config["scaleToken"] as? String == token))
    }

    var snapshot: String {
        encode(current)
    }

    func start(_ json: String, completion: @escaping Completion) {
        guard !active, !maintaining else { completion("operationActive"); return }
        guard let data = json.data(using: .utf8),
              var parsed = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        else { completion("invalidSetting"); return }
        if handle != 0 {
            _ = call(["op": "release", "handle": handle])
        }
        handle = 0; timer?.cancel(); timer = nil; current = [:]
        generation += 1; let expected = generation; config = parsed; active = true
        io.async { [self] in
            do {
                try FileManager.default.createDirectory(
                    at: directory,
                    withIntermediateDirectories: true
                )
                let selected = call([
                    "op": "historyModel",
                    "directory": directory.path,
                    "modelKey": parsed["modelKey"] ?? "",
                ])
                if selected["error"] != nil {
                    throw CocoaError(.fileReadUnknown)
                }
                if let model = selected["model"] as? [String: Any] {
                    parsed["model"] = model
                }
                let ready = parsed
                queue.async { [self] in
                    guard generation == expected else { completion("deviceUnavailable"); return }
                    let batch = call(["op": "create", "config": ready, "nowMs": now])
                    if let error = batch["error"] as? String {
                        active = false; completion(error); return
                    }
                    handle = (batch["handle"] as? NSNumber)?.uint64Value ?? 0
                    apply(batch, expected)
                    let clock = DispatchSource.makeTimerSource(queue: queue)
                    clock.schedule(deadline: .now(), repeating: .milliseconds(50))
                    clock
                        .setEventHandler { [weak self] in
                            guard let self else { return }; if active {
                                event(["op": "tick"])
                            } else {
                                timer?.cancel(); timer = nil
                            }
                        }
                    clock.resume(); timer = clock; completion(nil)
                }
            } catch {
                queue
                    .async { [self] in
                        if generation == expected {
                            active = false
                        }; completion("storageFailed")
                    }
            }
        }
    }

    func receive(_ id: String, token: String, bytes: [UInt8], receivedMs: Double) {
        guard owns(id, token), handle != 0 else { return }
        event([
            "op": "data",
            "role": id == config["machineId"] as? String ? "machine" : "scale",
            "bytes": bytes,
            "receivedMs": receivedMs,
        ])
    }

    func disconnected(_ id: String, token: String) {
        guard owns(id, token) else { return }
        guard handle != 0 else { stop("connectionLost"); return }
        event([
            "op": "disconnected",
            "role": id == config["machineId"] as? String ? "machine" : "scale",
        ])
    }

    func stop(_ reason: String, completion: Completion? = nil) {
        guard active else { completion?(nil); return }
        guard handle != 0 else { generation += 1; active = false; completion?(nil); return }
        if let completion {
            waiters.append(completion)
        }
        event(["op": "stop", "reason": reason])
    }

    private func event(_ input: [String: Any]) {
        var input = input; input["handle"] = handle; input["nowMs"] = now
        apply(call(input), generation)
    }

    private func apply(_ batch: [String: Any], _ expected: Int) {
        guard generation == expected else { return }
        guard batch["error"] == nil
        else {
            let pending = waiters; waiters.removeAll(); pending
                .forEach { $0("stopUnconfirmed") }; return
        }
        active = batch["active"] as? Bool ?? active
        for action in batch["actions"] as? [[String: Any]] ?? [] {
            let machine = action["role"] as? String == "machine"
            guard let id = config[machine ? "machineId" : "scaleId"] as? String,
                  let token = config[machine ? "machineToken" : "scaleToken"] as? String,
                  let actionID = action["id"],
                  let values = action["bytes"] as? [UInt8] else { continue }
            send(id, token, values) { [weak self] error in self?.queue.async { [weak self] in
                guard let self, generation == expected else { return }; event([
                    "op": "written",
                    "id": actionID,
                    "error": error != nil,
                ])
            } }
        }
        if let state = batch["state"] as? [String: Any] {
            current = ["state": state, "samples": batch["samples"] as? [Any] ?? []]
            changed(["type": "extraction", "snapshot": encode(current)])
            if state["stopConfirmed"] as? Bool == true ||
                state["reason"] as? String == "stopUnconfirmed" ||
                state["phase"] as? String == "completed" ||
                state["phase"] as? String == "fault"
            {
                let pending = waiters; waiters.removeAll(); pending.forEach { $0(nil) }
            }
        }
        if var record = batch["record"] as? [String: Any],
           let summary = record["summary"] as? [String: Any], let id = summary["id"] as? String
        {
            record["savedAtUnixMs"] = Date().timeIntervalSince1970 * 1000
            lastRecord = record
            if batch["retainHistory"] as? Bool != true {
                if !active {
                    io.async { [self] in
                        try? FileManager.default.removeItem(at: file(id))
                    }
                }
                return
            }
            let encoded = Data(encode(record).utf8)
            io.async { [self] in
                do { try FileManager.default.createDirectory(
                    at: directory,
                    withIntermediateDirectories: true
                ); try encoded.write(to: file(id), options: .atomic)
                if record["trainedModel"] is [String: Any] {
                    let committed = call([
                        "op": "historyCommitModel",
                        "directory": directory.path,
                        "record": record,
                    ])
                    if committed["error"] != nil {
                        throw CocoaError(.fileWriteUnknown)
                    }
                }
                } catch { queue.async {
                    [self] in if generation == expected {
                        event([
                            "op": "stop",
                            "reason": "storageFailed",
                        ])
                    }
                } }
            }
        }
    }

    private func file(_ id: String) -> URL {
        let digest = SHA256.hash(data: Data(id.utf8)).map { String(format: "%02x", $0) }.joined()
        return directory.appendingPathComponent(digest + ".json")
    }

    func history(_ completion: @escaping (String?, String?) -> Void) {
        io.async { [self] in
            let result = call(["op": "historyList", "directory": directory.path])
            let error = result["error"] as? String
            let encoded = encode(result["records"] as? [[String: Any]] ?? [])
            queue.async { completion(error, error == nil ? encoded : nil) }
        }
    }

    func record(_ id: String, completion: @escaping (String?, String?) -> Void) {
        if let lastRecord,
           (lastRecord["summary"] as? [String: Any])?["id"] as? String == id
        {
            completion(
                nil,
                encode(lastRecord)
            ); return
        }
        io.async { [self] in
            var value: String?
            if let data = try? Data(contentsOf: file(id)),
               var record = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
               var summary = record["summary"] as? [String: Any]
            {
                if !["completed", "fault"]
                    .contains(summary["phase"] as? String ?? "")
                {
                    summary["phase"] = "fault"; summary["reason"] =
                        "interrupted"; summary["learningApplied"] = false
                }
                record["summary"] = summary; value = encode(record)
            }
            let result = value; queue.async { completion(nil, result) }
        }
    }

    private func maintain(
        _ input: [String: Any],
        deletedID: String?,
        completion: @escaping (String?, String?) -> Void
    ) {
        guard !active, !maintaining else { completion("operationActive", nil); return }
        maintaining = true
        io.async { [self] in
            var request = input; request["directory"] = directory.path
            let result = call(request)
            queue.async { [self] in
                maintaining = false
                let error = result["error"] as? String
                if error == nil {
                    if handle != 0 {
                        _ = call(["op": "release", "handle": handle]); handle = 0
                    }
                    if let deletedID,
                       (lastRecord?["summary"] as? [String: Any])?["id"] as? String ==
                       deletedID
                    {
                        lastRecord = nil; current = [:]
                    }
                }
                completion(error, encode(result))
            }
        }
    }

    func saveFailedRecord(_ id: String, completion: @escaping (String?, String?) -> Void) {
        guard let record = lastRecord,
              (record["summary"] as? [String: Any])?["id"] as? String == id
        else { completion("invalidSetting", nil); return }
        maintain(
            ["op": "historySaveFailed", "record": record, "recordPath": file(id).path],
            deletedID: nil
        ) { [self] error, result in
            if error == nil, let data = result?.data(using: .utf8),
               let saved = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            {
                lastRecord = saved["record"] as? [String: Any]
            }
            completion(error, result)
        }
    }

    func setLearningInclusion(
        _ id: String,
        included: Bool,
        completion: @escaping (String?, String?) -> Void
    ) {
        maintain(
            [
                "op": "historySetLearningInclusion",
                "recordPath": file(id).path,
                "included": included,
            ],
            deletedID: nil
        ) { [self] error, result in
            var record: [String: Any]?
            if error == nil, let data = result?.data(using: .utf8),
               let saved = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            {
                record = saved["record"] as? [String: Any]
                if (lastRecord?["summary"] as? [String: Any])?["id"] as? String == id {
                    lastRecord = record
                }
            }
            completion(error, record.map { encode($0) })
        }
    }

    func deleteRecord(
        _ id: String,
        legacyModels: String,
        completion: @escaping (String?, String?) -> Void
    ) {
        guard let data = legacyModels.data(using: .utf8),
              let seeds = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        else { completion(
            "invalidSetting",
            nil
        ); return }
        maintain(
            ["op": "historyDelete", "recordPath": file(id).path, "legacyModels": seeds],
            deletedID: id,
            completion: completion
        )
    }

    func retrain(_ records: String, completion: @escaping (String?, String?) -> Void) {
        guard let data = records.data(using: .utf8),
              let legacy = (try? JSONSerialization.jsonObject(with: data)) as? [[String: Any]]
        else { completion(
            "invalidSetting",
            nil
        ); return }
        maintain(
            ["op": "historyRetrain", "records": legacy],
            deletedID: nil,
            completion: completion
        )
    }

    func shutdown() {
        stop("background")
        if handle != 0 {
            event(["op": "disconnected", "role": "machine"]); _ = call([
                "op": "release",
                "handle": handle,
            ])
        }
        generation += 1; active = false; timer?.cancel(); timer = nil
    }
}
