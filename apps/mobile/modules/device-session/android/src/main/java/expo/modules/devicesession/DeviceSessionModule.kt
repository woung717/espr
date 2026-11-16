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
                gatt: Map<String, String>,
                options: Map<String, Any>,
                promise: Promise
            ->
            operate(promise) {
                it.open(
                    id,
                    requiresBond,
                    token,
                    gatt,
                    (options["mtu"] as? Number)?.toInt() ?: 247,
                    (options["settleMs"] as? Number)?.toInt() ?: 0,
                    complete(promise)
                )
            }
        }
        AsyncFunction("read") { id: String, token: String, service: String, characteristic: String, promise: Promise ->
            operate(promise) { manager ->
                manager.read(id, token, service, characteristic) { error, bytes ->
                    if (error !=
                        null
                    ) {
                        promise.reject(error, error, null)
                    } else {
                        promise.resolve(bytes?.map { it.toInt() and 255 })
                    }
                }
            }
        }
        AsyncFunction("write") { id: String, token: String, bytes: List<Int>, promise: Promise ->
            operate(promise) {
                it.write(id, token, bytes.map { value -> value.toByte() }.toByteArray(), complete(promise))
            }
        }
        AsyncFunction("close") { id: String, token: String, promise: Promise ->
            operate(promise) { it.close(id, token, complete(promise)) }
        }
        AsyncFunction("startExtraction") { config: String, promise: Promise ->
            operate(promise) { it.startExtraction(config, complete(promise)) }
        }
        AsyncFunction("stopExtraction") { reason: String, promise: Promise ->
            operate(promise) { it.stopExtraction(reason, complete(promise)) }
        }
        AsyncFunction("getExtractionSnapshot") { promise: Promise ->
            operate(promise) { promise.resolve(it.extractionSnapshot()) }
        }
        AsyncFunction("getExtractionHistory") { promise: Promise ->
            operate(promise) {
                it.extractionHistory { error, result ->
                    if (error ==
                        null
                    ) {
                        promise.resolve(result)
                    } else {
                        promise.reject(error, error, null)
                    }
                }
            }
        }
        AsyncFunction("getExtractionRecord") { id: String, promise: Promise ->
            operate(promise) {
                it.extractionRecord(id) { error, result ->
                    if (error ==
                        null
                    ) {
                        promise.resolve(result)
                    } else {
                        promise.reject(error, error, null)
                    }
                }
            }
        }
        AsyncFunction("saveFailedExtractionRecord") { id: String, promise: Promise ->
            operate(promise) {
                it.saveFailedExtractionRecord(id) { error, _ ->
                    if (error == null) promise.resolve() else promise.reject(error, error, null)
                }
            }
        }
        AsyncFunction("setExtractionLearningInclusion") { id: String, included: Boolean, promise: Promise ->
            operate(promise) {
                it.setExtractionLearningInclusion(id, included) { error, result ->
                    if (error == null) promise.resolve(result) else promise.reject(error, error, null)
                }
            }
        }
        AsyncFunction("deleteExtractionRecord") { id: String, legacyModels: String, promise: Promise ->
            operate(promise) {
                it.deleteExtractionRecord(id, legacyModels) { error, _ ->
                    if (error ==
                        null
                    ) {
                        promise.resolve()
                    } else {
                        promise.reject(error, error, null)
                    }
                }
            }
        }
        AsyncFunction("retrainExtractionModels") { records: String, promise: Promise ->
            operate(promise) {
                it.retrainExtractionModels(records) { error, result ->
                    if (error ==
                        null
                    ) {
                        promise.resolve(result)
                    } else {
                        promise.reject(error, error, null)
                    }
                }
            }
        }
        OnActivityEntersBackground {
            central?.let { manager -> manager.handler.post { manager.backgroundExtraction() } }
        }
        OnDestroy {
            central?.let { manager -> manager.handler.post { manager.shutdown() } }
            central = null
        }
    }
}
