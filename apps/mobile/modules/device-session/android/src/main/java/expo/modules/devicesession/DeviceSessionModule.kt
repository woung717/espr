package expo.modules.devicesession

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

@Suppress("UNUSED_PARAMETER")
class DeviceSessionModule : Module() {
    private var central: DeviceCentral? = null
    private fun operate(promise: Promise, action: (DeviceCentral) -> Unit) {
        central?.let { manager -> manager.handler.post { action(manager) } }
            ?: promise.reject("unavailable", "Native transport unavailable", null)
    }
    private fun complete(promise: Promise): (String?) -> Unit = { error ->
        if (error == null) promise.resolve(null) else promise.reject(error, error, null)
    }
    override fun definition() = ModuleDefinition {
        Name("DeviceSession")
        Events("onEvent")
        OnCreate { central = DeviceCentral(requireNotNull(appContext.reactContext)) { sendEvent("onEvent", it) } }
        AsyncFunction("getState") { promise: Promise -> operate(promise) { promise.resolve(it.snapshot()) } }
        AsyncFunction("scan") { promise: Promise ->
            operate(promise) {
                it.scan()
                promise.resolve(null)
            }
        }
        AsyncFunction("stopScan") { promise: Promise ->
            operate(promise) {
                it.stopScan()
                promise.resolve(null)
            }
        }
        AsyncFunction("open") {
                id: String,
                requiresBond: Boolean,
                token: String,
                pairingProbe: List<Int>,
                promise: Promise
            ->
            operate(promise) { it.open(id, requiresBond, token, complete(promise)) }
        }
        AsyncFunction("write") { id: String, token: String, bytes: List<Int>, promise: Promise ->
            operate(promise) {
                it.write(id, token, bytes.map { value -> value.toByte() }.toByteArray(), complete(promise))
            }
        }
        AsyncFunction("close") { id: String, token: String, promise: Promise ->
            operate(promise) { it.close(id, token, complete(promise)) }
        }
        OnDestroy {
            central?.let { manager -> manager.handler.post { manager.shutdown() } }
            central = null
        }
    }
}
