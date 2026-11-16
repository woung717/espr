import ExpoModulesCore

public final class DeviceSessionModule: Module {
    private var central: DeviceCentral?

    private func operate(_ promise: Promise, _ action: @escaping (DeviceCentral) -> Void) {
        guard let central
        else { promise.reject("unavailable", "Native transport unavailable"); return }
        central.queue.async { action(central) }
    }

    private func completion(_ promise: Promise) -> DeviceCentral.Completion {
        { error in
            if let error {
                promise.reject(error, error)
            } else {
                promise.resolve()
            }
        }
    }

    public func definition() -> ModuleDefinition {
        Name("DeviceSession")
        Events("onEvent")
        OnCreate {
            let central = DeviceCentral()
            central.changed = { [weak self] event in self?.sendEvent("onEvent", event) }
            self.central = central
        }
        AsyncFunction("getState") { (promise: Promise) in
            self.operate(promise) { promise.resolve($0.snapshot) }
        }
        AsyncFunction("scan") { (promise: Promise) in
            self.operate(promise) { $0.scan(); promise.resolve() }
        }
        AsyncFunction("stopScan") { (promise: Promise) in
            self.operate(promise) { $0.stopScan(); promise.resolve() }
        }
        AsyncFunction("open") { (
            id: String,
            requiresBond: Bool,
            token: String,
            pairingProbe: [UInt8],
            profile: [String: String],
            _: [String: Any],
            promise: Promise
        ) in
            // CoreBluetooth negotiates MTU itself; the Android-only request is ignored.
            self.operate(promise) { $0.open(
                id: id,
                requiresBond: requiresBond,
                token: token,
                pairingProbe: pairingProbe,
                profile: profile,
                completion: self.completion(promise)
            ) }
        }
        AsyncFunction("read") { (
            id: String,
            token: String,
            service: String,
            characteristic: String,
            promise: Promise
        ) in
            self.operate(promise) { $0.read(
                id: id,
                token: token,
                service: service,
                characteristic: characteristic
            ) { error, bytes in
                if let error {
                    promise.reject(error, error)
                } else {
                    promise.resolve(bytes)
                }
            } }
        }
        AsyncFunction("write") { (id: String, token: String, bytes: [UInt8], promise: Promise) in
            self.operate(promise) { $0.write(
                id: id,
                token: token,
                bytes: bytes,
                completion: self.completion(promise)
            ) }
        }
        AsyncFunction("close") { (id: String, token: String, promise: Promise) in
            self.operate(promise) { $0.close(
                id: id,
                token: token,
                completion: self.completion(promise)
            ) }
        }
        AsyncFunction("startExtraction") { (config: String, promise: Promise) in
            self.operate(promise) { $0.startExtraction(
                config,
                completion: self.completion(promise)
            ) }
        }
        AsyncFunction("stopExtraction") { (reason: String, promise: Promise) in
            self.operate(promise) { $0.stopExtraction(
                reason,
                completion: self.completion(promise)
            ) }
        }
        AsyncFunction("getExtractionSnapshot") { (promise: Promise) in
            self.operate(promise) { promise.resolve($0.extractionSnapshot) }
        }
        AsyncFunction("getExtractionHistory") { (promise: Promise) in
            self
                .operate(promise) { $0.extractionHistory { error, result in
                    if let error {
                        promise.reject(
                            error,
                            error
                        )
                    } else {
                        promise.resolve(result)
                    }
                } }
        }
        AsyncFunction("getExtractionRecord") { (id: String, promise: Promise) in
            self
                .operate(promise) { $0.extractionRecord(id) { error, result in
                    if let error {
                        promise.reject(
                            error,
                            error
                        )
                    } else {
                        promise.resolve(result)
                    }
                } }
        }
        AsyncFunction("saveFailedExtractionRecord") { (id: String, promise: Promise) in
            self.operate(promise) { $0.saveFailedExtractionRecord(id) { error, _ in
                if let error {
                    promise.reject(error, error)
                } else {
                    promise.resolve()
                }
            } }
        }
        AsyncFunction("setExtractionLearningInclusion") { (
            id: String,
            included: Bool,
            promise: Promise
        ) in
            self
                .operate(promise) {
                    $0.setExtractionLearningInclusion(id, included: included) { error, result in
                        if let error {
                            promise.reject(error, error)
                        } else {
                            promise.resolve(result)
                        }
                    }
                }
        }
        AsyncFunction("deleteExtractionRecord") { (
            id: String,
            legacyModels: String,
            promise: Promise
        ) in
            self
                .operate(promise) {
                    $0
                        .deleteExtractionRecord(id, legacyModels: legacyModels) { error, _ in
                            if let error {
                                promise.reject(
                                    error,
                                    error
                                )
                            } else {
                                promise.resolve()
                            }
                        }
                }
        }
        AsyncFunction("retrainExtractionModels") { (records: String, promise: Promise) in
            self
                .operate(promise) { $0.retrainExtractionModels(records) { error, result in
                    if let error {
                        promise.reject(
                            error,
                            error
                        )
                    } else {
                        promise.resolve(result)
                    }
                } }
        }
        OnAppEntersBackground {
            if let central = self
                .central
            {
                central.queue.async { central.backgroundExtraction() }
            }
        }
        OnDestroy {
            if let central = self.central {
                central.queue.async { central.shutdown() }
            }
        }
    }
}
