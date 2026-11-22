package expo.modules.devicesession

import android.content.Context
import android.os.Handler
import android.os.SystemClock
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

/** Runs entirely on DeviceCentral's BLE thread. File I/O runs on a separate ordered executor. */
internal class NativeExtraction(
    context: Context,
    private val handler: Handler,
    private val send: (String, String, ByteArray, (String?) -> Unit) -> Unit,
    private val emit: (Map<String, Any?>) -> Unit
) {
    private val directory = File(context.filesDir, "extraction-rust-v1")
    private val io = Executors.newSingleThreadExecutor()
    private var handle = 0L
    private var config = JSONObject()
    private var active = false
    private var maintaining = false
    private var generation = 0
    private var current = JSONObject()

    @Volatile private var lastRecord: JSONObject? = null
    private val stopWaiters = mutableListOf<(String?) -> Unit>()
    private fun now() = SystemClock.elapsedRealtimeNanos() / 1000000.0
    fun owns(id: String, token: String): Boolean = active &&
        (
            (config.optString("machineId") == id && config.optString("machineToken") == token) ||
                (config.optString("scaleId") == id && config.optString("scaleToken") == token)
            )
    fun snapshot(): String = current.toString()
    fun start(value: String, completion: (String?) -> Unit) {
        if (active || maintaining) {
            completion("operationActive")
            return
        }
        val parsed = try {
            JSONObject(value)
        } catch (_: Exception) {
            completion("invalidSetting")
            return
        }
        if (handle != 0L) RustControlBridge.call(JSONObject().put("op", "release").put("handle", handle).toString())
        handle = 0L
        handler.removeCallbacks(tick)
        current = JSONObject()
        generation++
        val expected = generation
        config = parsed
        active = true
        io.execute {
            try {
                directory.mkdirs()
                val selected =
                    JSONObject(
                        RustControlBridge.call(
                            JSONObject().put(
                                "op",
                                "historyModel"
                            ).put(
                                "directory",
                                directory.absolutePath
                            ).put("modelKey", parsed.getString("modelKey")).toString()
                        )
                    )
                check(!selected.has("error"))
                selected.optJSONObject("model")?.let { parsed.put("model", it) }
                handler.post {
                    if (expected != generation) {
                        completion("deviceUnavailable")
                        return@post
                    }
                    val batch =
                        JSONObject(
                            RustControlBridge.call(
                                JSONObject().put("op", "create").put("config", parsed).put("nowMs", now()).toString()
                            )
                        )
                    if (batch.has("error")) {
                        active = false
                        completion(batch.getString("error"))
                        return@post
                    }
                    handle = batch.getLong("handle")
                    apply(batch, expected)
                    handler.post(tick)
                    completion(null)
                }
            } catch (_: Exception) {
                handler.post {
                    if (expected ==
                        generation
                    ) {
                        active = false
                    }
                    completion("storageFailed")
                }
            }
        }
    }
    fun data(id: String, token: String, bytes: ByteArray, receivedMs: Double) {
        if (!owns(id, token) || handle == 0L) return
        event(
            JSONObject().put("op", "data").put(
                "role",
                if (id ==
                    config.optString("machineId")
                ) {
                    "machine"
                } else {
                    "scale"
                }
            )
                .put("receivedMs", receivedMs).put("bytes", JSONArray(bytes.map { it.toInt() and 255 }))
        )
    }
    fun disconnected(id: String, token: String) {
        if (!owns(id, token)) return
        if (handle == 0L) {
            stop("connectionLost")
            return
        }
        event(
            JSONObject().put("op", "disconnected").put(
                "role",
                if (id ==
                    config.optString("machineId")
                ) {
                    "machine"
                } else {
                    "scale"
                }
            )
        )
    }
    fun stop(reason: String, completion: ((String?) -> Unit)? = null) {
        if (!active) {
            completion?.invoke(null)
            return
        }
        if (handle == 0L) {
            generation++
            active = false
            completion?.invoke(null)
            return
        }
        completion?.let { stopWaiters.add(it) }
        event(JSONObject().put("op", "stop").put("reason", reason))
    }
    private fun event(input: JSONObject) {
        input.put("handle", handle).put("nowMs", now())
        try {
            apply(JSONObject(RustControlBridge.call(input.toString())), generation)
        } catch (
            _: Exception
        ) {
            active = false
            stopWaiters.toList().forEach { it("stopUnconfirmed") }
            stopWaiters.clear()
        }
    }
    private fun apply(batch: JSONObject, expected: Int) {
        if (expected != generation) return
        if (batch.has("error")) {
            stopWaiters.toList().forEach { it("stopUnconfirmed") }
            stopWaiters.clear()
            return
        }
        active = batch.optBoolean("active", active)
        batch.optJSONArray("actions")?.let { actions ->
            for (i in 0 until actions.length()) {
                val action = actions.getJSONObject(i)
                val role = action.getString("role")
                val id = config.getString(if (role == "machine") "machineId" else "scaleId")
                val token = config.getString(if (role == "machine") "machineToken" else "scaleToken")
                val values = action.getJSONArray("bytes")
                val bytes = ByteArray(values.length()) { values.getInt(it).toByte() }
                send(id, token, bytes) { error ->
                    handler.post {
                        if (expected ==
                            generation
                        ) {
                            event(
                                JSONObject().put("op", "written").put("id", action.getLong("id")).put(
                                    "error",
                                    error != null
                                )
                            )
                        }
                    }
                }
            }
        }
        val state = batch.optJSONObject("state")
        if (state != null) {
            current = JSONObject().put("state", state).put("samples", batch.optJSONArray("samples") ?: JSONArray())
            emit(mapOf("type" to "extraction", "snapshot" to current.toString()))
            if (state.optBoolean("stopConfirmed") ||
                state.optString("reason") == "stopUnconfirmed" ||
                state.optString("phase") == "completed" ||
                state.optString("phase") == "fault"
            ) {
                val waiters = stopWaiters.toList()
                stopWaiters.clear()
                waiters.forEach { it(null) }
            }
        }
        batch.optJSONObject("record")?.let { record ->
            record.put("savedAtUnixMs", System.currentTimeMillis())
            lastRecord = record
            if (!batch.optBoolean("retainHistory")) {
                if (!active) io.execute { file(record.getJSONObject("summary").getString("id")).delete() }
                return@let
            }
            val encoded = record.toString()
            val id = record.getJSONObject("summary").getString("id")
            io.execute {
                try {
                    directory.mkdirs()
                    val destination = file(id)
                    val temporary = File(destination.path + ".tmp")
                    temporary.writeText(encoded)
                    check(temporary.renameTo(destination))
                    if (record.optJSONObject("trainedModel") != null) {
                        val committed =
                            JSONObject(
                                RustControlBridge.call(
                                    JSONObject().put(
                                        "op",
                                        "historyCommitModel"
                                    ).put("directory", directory.absolutePath).put("record", record).toString()
                                )
                            )
                        check(!committed.has("error"))
                    }
                } catch (_: Exception) {
                    handler.post {
                        if (expected ==
                            generation
                        ) {
                            event(JSONObject().put("op", "stop").put("reason", "storageFailed"))
                        }
                    }
                }
            }
        }
    }
    private val tick = object : Runnable {
        override fun run() {
            if (active &&
                handle != 0L
            ) {
                event(JSONObject().put("op", "tick"))
                if (active) handler.postDelayed(this, 50)
            }
        }
    }
    private fun file(id: String): File {
        val name = MessageDigest.getInstance("SHA-256").digest(id.toByteArray()).joinToString("") {
            "%02x".format(it.toInt() and 255)
        }
        return File(directory, "$name.json")
    }
    fun history(completion: (String?, String?) -> Unit) {
        io.execute {
            try {
                val result =
                    JSONObject(
                        RustControlBridge.call(
                            JSONObject().put("op", "historyList").put("directory", directory.absolutePath).toString()
                        )
                    )
                val error = result.optString("error").takeIf { it.isNotEmpty() }
                val encoded = result.optJSONArray("records")?.toString() ?: "[]"
                handler.post { completion(error, if (error == null) encoded else null) }
            } catch (_: Exception) {
                handler.post { completion("storageFailed", null) }
            }
        }
    }
    fun record(id: String, completion: (String?, String?) -> Unit) {
        lastRecord?.takeIf { it.optJSONObject("summary")?.optString("id") == id }?.let {
            completion(null, it.toString())
            return
        }
        io.execute {
            val result = try {
                file(id).takeIf { it.exists() }?.readText()?.let { encoded ->
                    val record = JSONObject(encoded)
                    val summary = record.getJSONObject("summary")
                    if (summary.optString("phase") !in listOf("completed", "fault")) {
                        summary.put("phase", "fault").put("reason", "interrupted").put("learningApplied", false)
                    }
                    record.toString()
                }
            } catch (_: Exception) {
                null
            }
            handler.post { completion(null, result) }
        }
    }
    private fun maintain(input: JSONObject, deletedId: String?, completion: (String?, String?) -> Unit) {
        if (active || maintaining) {
            completion("operationActive", null)
            return
        }
        maintaining = true
        io.execute {
            val result = try {
                JSONObject(RustControlBridge.call(input.put("directory", directory.absolutePath).toString()))
            } catch (_: Exception) {
                JSONObject().put("error", "storageFailed")
            }
            handler.post {
                maintaining = false
                val error = result.optString("error").takeIf { it.isNotEmpty() }
                if (error == null) {
                    if (handle !=
                        0L
                    ) {
                        RustControlBridge.call(JSONObject().put("op", "release").put("handle", handle).toString())
                        handle =
                            0L
                    }
                    if (deletedId != null &&
                        lastRecord?.optJSONObject("summary")?.optString("id") == deletedId
                    ) {
                        lastRecord = null
                        current =
                            JSONObject()
                    }
                }
                completion(error, result.toString())
            }
        }
    }
    fun saveFailedRecord(id: String, completion: (String?, String?) -> Unit) {
        val record = lastRecord?.takeIf { it.optJSONObject("summary")?.optString("id") == id }
        if (record == null) {
            completion("invalidSetting", null)
            return
        }
        maintain(
            JSONObject().put("op", "historySaveFailed").put("record", JSONObject(record.toString()))
                .put("recordPath", file(id).absolutePath),
            null
        ) { error, result ->
            if (error == null) lastRecord = JSONObject(result!!).getJSONObject("record")
            completion(error, result)
        }
    }
    fun setLearningInclusion(id: String, included: Boolean, completion: (String?, String?) -> Unit) {
        maintain(
            JSONObject().put("op", "historySetLearningInclusion").put("recordPath", file(id).absolutePath)
                .put("included", included),
            null
        ) { error, result ->
            val record = if (error == null) JSONObject(result!!).getJSONObject("record") else null
            if (record != null && lastRecord?.optJSONObject("summary")?.optString("id") == id) {
                lastRecord = record
            }
            completion(error, record?.toString())
        }
    }
    fun deleteRecord(id: String, legacyModels: String, completion: (String?, String?) -> Unit) {
        val seeds = try {
            JSONObject(legacyModels)
        } catch (_: Exception) {
            completion("invalidSetting", null)
            return
        }
        maintain(
            JSONObject().put("op", "historyDelete").put("recordPath", file(id).absolutePath).put("legacyModels", seeds),
            id,
            completion
        )
    }
    fun retrain(records: String, completion: (String?, String?) -> Unit) {
        val legacy = try {
            JSONArray(records)
        } catch (_: Exception) {
            completion("invalidSetting", null)
            return
        }
        maintain(JSONObject().put("op", "historyRetrain").put("records", legacy), null, completion)
    }
    fun shutdown() {
        handler.removeCallbacks(tick)
        stop("background")
        if (handle !=
            0L
        ) {
            event(JSONObject().put("op", "disconnected").put("role", "machine"))
            RustControlBridge.call(JSONObject().put("op", "release").put("handle", handle).toString())
        }
        generation++
        active = false
        io.shutdown()
    }
}
