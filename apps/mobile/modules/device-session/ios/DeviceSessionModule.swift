import ExpoModulesCore

public final class DeviceSessionModule: Module {
    private var central: DeviceCentral?
    public func definition() -> ModuleDefinition {
        Name("DeviceSession")
        Events("onEvent")
        OnCreate {
            let central = DeviceCentral()
            central.changed = { [weak self] event in self?.sendEvent("onEvent", event) }
            self.central = central
        }
        AsyncFunction("getState") { (promise: Promise) in
            guard let central = self.central else { promise.reject(
                "unavailable",
                "Native transport unavailable"
            ); return }
            central.queue.async { promise.resolve(central.snapshot) }
        }
        AsyncFunction("scan") { (promise: Promise) in
            guard let central = self.central else { promise.reject(
                "unavailable",
                "Native transport unavailable"
            ); return }
            central.queue.async { central.scan(); promise.resolve() }
        }
        AsyncFunction("stopScan") { (promise: Promise) in
            guard let central = self.central else { promise.reject(
                "unavailable",
                "Native transport unavailable"
            ); return }
            central.queue.async { central.stopScan(); promise.resolve() }
        }
        AsyncFunction("open") { (
            id: String,
            requiresBond: Bool,
            token: String,
            pairingProbe: [UInt8],
            promise: Promise
        ) in
            guard let central = self.central else { promise.reject(
                "unavailable",
                "Native transport unavailable"
            ); return }
            central.queue
                .async { central.open(
                    id: id,
                    requiresBond: requiresBond,
                    token: token,
                    pairingProbe: pairingProbe
                ) { error in
                    if let error {
                        promise.reject(error, error)
                    } else {
                        promise.resolve()
                    }
                } }
        }
        AsyncFunction("write") { (id: String, token: String, bytes: [UInt8], promise: Promise) in
            guard let central = self.central else { promise.reject(
                "unavailable",
                "Native transport unavailable"
            ); return }
            central.queue.async { central.write(id: id, token: token, bytes: bytes) { error in
                if let error {
                    promise.reject(error, error)
                } else {
                    promise.resolve()
                }
            } }
        }
        AsyncFunction("close") { (id: String, token: String, promise: Promise) in
            guard let central = self.central else { promise.reject(
                "unavailable",
                "Native transport unavailable"
            ); return }
            central.queue.async { central.close(id: id, token: token) { error in
                if let error {
                    promise.reject(error, error)
                } else {
                    promise.resolve()
                }
            } }
        }
        OnDestroy {
            if let central = self.central {
                central.queue.async { central.shutdown() }
            }
        }
    }
}
