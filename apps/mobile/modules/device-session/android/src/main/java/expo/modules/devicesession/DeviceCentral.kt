package expo.modules.devicesession

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import java.util.UUID

/** One native GATT owner. Rust owns the automatic extraction critical path. */
@SuppressLint("MissingPermission")
@Suppress("DEPRECATION", "OVERRIDE_DEPRECATION")
class DeviceCentral(private val context: Context, private val changed: (Map<String, Any?>) -> Unit) {
    private val thread = HandlerThread("espr-ble").apply { start() }
    val handler = Handler(thread.looper)
    private val adapter = context.getSystemService(BluetoothManager::class.java)?.adapter
    private val discovered = mutableMapOf<String, BluetoothDevice>()
    private val links = mutableMapOf<String, Link>()
    private val gatts = mutableMapOf<String, BluetoothGatt>()
    private var scanning = false
    private var scanGeneration = 0
    private var stopped = false
    private val cccd = uuid("2902")
    private val extraction =
        NativeExtraction(context, handler, { id, token, bytes, completion ->
            rawWrite(id, token, bytes, completion)
        }, ::emit)
    fun startExtraction(config: String, completion: (String?) -> Unit) {
        val value = org.json.JSONObject(config)
        for (role in listOf("machine", "scale")) {
            val link = links[value.optString("${role}Id")]
            if (link == null || link.token != value.optString("${role}Token") || link.opening != null ||
                link.writing != null ||
                link.reading != null
            ) {
                completion("deviceUnavailable")
                return
            }
        }
        extraction.start(config, completion)
    }
    fun stopExtraction(reason: String, completion: (String?) -> Unit) = extraction.stop(reason, completion)
    fun extractionSnapshot() = extraction.snapshot()
    fun extractionHistory(completion: (String?, String?) -> Unit) = extraction.history(completion)
    fun extractionRecord(id: String, completion: (String?, String?) -> Unit) = extraction.record(id, completion)
    fun saveFailedExtractionRecord(id: String, completion: (String?, String?) -> Unit) =
        extraction.saveFailedRecord(id, completion)
    fun setExtractionLearningInclusion(id: String, included: Boolean, completion: (String?, String?) -> Unit) =
        extraction.setLearningInclusion(id, included, completion)
    fun deleteExtractionRecord(id: String, legacyModels: String, completion: (String?, String?) -> Unit) =
        extraction.deleteRecord(id, legacyModels, completion)
    fun retrainExtractionModels(records: String, completion: (String?, String?) -> Unit) =
        extraction.retrain(records, completion)
    fun backgroundExtraction() = extraction.stop("background")
    private class Link(
        val token: String,
        val requiresBond: Boolean,
        val service: UUID,
        val notify: UUID,
        val writeID: UUID,
        val mtu: Int,
        val settleMs: Long,
        var opening: ((String?) -> Unit)?
    ) {
        var reading: ((String?, ByteArray?) -> Unit)? = null
        var readID: UUID? = null
        var writing: ((String?) -> Unit)? = null
        var waitingBond = false
        var tx: BluetoothGattCharacteristic? = null
        var deadline = LinkDeadline(now = SystemClock.elapsedRealtime(), timeout = 10000)
        val openingPlan = LinkOpeningSequence()
        var mtuFallback: Runnable? = null
    }
    private fun uuid(short: String) = UUID.fromString("0000$short-0000-1000-8000-00805f9b34fb")
    private fun permitted(): Boolean = if (Build.VERSION.SDK_INT >= 31) {
        context.checkSelfPermission(Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED &&
            context.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED
    } else {
        context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
    }
    private fun bluetoothState(): String = try {
        when {
            adapter == null -> "unsupported"
            !permitted() -> "unauthorized"
            !adapter.isEnabled -> "poweredOff"
            else -> "poweredOn"
        }
    } catch (_: SecurityException) {
        "unauthorized"
    }
    fun snapshot(): Map<String, Any?> = mapOf("scanning" to scanning, "bluetoothState" to bluetoothState())
    private fun emit(event: Map<String, Any?>) {
        if (!stopped) changed(event)
    }
    private fun adapterEvent() = emit(snapshot() + mapOf("type" to "adapter"))
    fun scan() {
        if (bluetoothState() != "poweredOn") {
            adapterEvent()
            return
        }
        stopScan()
        try {
            adapter!!.bluetoothLeScanner.startScan(
                null,
                ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(),
                scanner
            )
            scanning = true
            val generation = ++scanGeneration
            handler.postDelayed({ if (generation == scanGeneration) stopScan() }, 15000)
        } catch (_: Exception) {
            emit(mapOf("type" to "scanError", "code" to "scanFailed"))
        }
        adapterEvent()
    }
    fun stopScan() {
        if (scanning && permitted()) {
            try {
                adapter?.bluetoothLeScanner?.stopScan(scanner)
            } catch (_: Exception) { }
        }
        scanning = false
        scanGeneration++
        adapterEvent()
    }
    private val scanner = object : ScanCallback() {
        override fun onScanResult(callbackType: Int, result: ScanResult) {
            handler.post {
                if (!scanning || !permitted()) return@post
                val record = result.scanRecord ?: return@post
                val id = result.device.address
                discovered[id] = result.device
                emit(
                    mapOf(
                        "type" to "discovery",
                        "id" to id,
                        "name" to (record.deviceName ?: result.device.name ?: "Bluetooth device"),
                        "rssi" to result.rssi,
                        "services" to (record.serviceUuids?.map { it.uuid.toString() } ?: emptyList<String>()),
                        "manufacturer" to record.getManufacturerSpecificData(0xffff)?.map { it.toInt() and 255 }
                    )
                )
            }
        }
        override fun onScanFailed(errorCode: Int) {
            handler.post {
                scanning = false
                emit(
                    mapOf(
                        "type" to "scanError",
                        "code" to "scanFailed"
                    )
                )
                adapterEvent()
            }
        }
    }
    fun open(
        id: String,
        requiresBond: Boolean,
        token: String,
        profile: Map<String, String>,
        mtu: Int,
        settleMs: Int,
        completion: (String?) -> Unit
    ) {
        if (bluetoothState() != "poweredOn") {
            completion(bluetoothState())
            return
        }
        if (links.containsKey(id)) {
            completion("connectionBusy")
            return
        }
        val device = discovered[id] ?: try {
            adapter?.getRemoteDevice(id)
        } catch (_: IllegalArgumentException) {
            null
        }
        if (device == null) {
            completion("deviceUnavailable")
            return
        }
        stopScan()
        links[id] =
            Link(
                token,
                requiresBond,
                UUID.fromString(profile.getValue("service")),
                UUID.fromString(profile.getValue("notify")),
                UUID.fromString(profile.getValue("write")),
                mtu.coerceIn(23, 517),
                settleMs.coerceAtLeast(0).toLong(),
                completion
            )
        try {
            val gatt = device.connectGatt(context, false, callback, BluetoothDevice.TRANSPORT_LE)
            if (gatt == null) fail(id, "connectionFailed") else gatts[id] = gatt
        } catch (_: Exception) {
            fail(id, "connectionFailed")
        }
    }
    fun write(id: String, token: String, bytes: ByteArray, completion: (String?) -> Unit) {
        if (extraction.owns(id, token)) {
            completion("operationActive")
            return
        }
        rawWrite(id, token, bytes, completion)
    }
    private fun rawWrite(id: String, token: String, bytes: ByteArray, completion: (String?) -> Unit) {
        val link = links[id]
        val gatt = gatts[id]
        val tx = link?.tx
        if (link == null || link.token != token || link.opening != null || gatt == null ||
            tx == null
        ) {
            completion("disconnected")
            return
        }
        if (link.writing != null || link.reading != null) {
            completion("writeBusy")
            return
        }
        if (bytes.size > 20) {
            completion("frameTooLarge")
            return
        }
        link.writing = completion
        link.deadline = LinkDeadline(now = SystemClock.elapsedRealtime(), timeout = 5000)
        val writeType = if (tx.properties and BluetoothGattCharacteristic.PROPERTY_WRITE !=
            0
        ) {
            BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
        } else {
            BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
        }
        try {
            val accepted = if (Build.VERSION.SDK_INT >=
                33
            ) {
                gatt.writeCharacteristic(tx, bytes, writeType) == BluetoothStatusCodes.SUCCESS
            } else {
                tx.writeType = writeType
                tx.value = bytes
                gatt.writeCharacteristic(tx)
            }
            if (!accepted) fail(id, "gattUnavailable")
        } catch (_: Exception) {
            fail(id, "gattUnavailable")
        }
    }
    fun read(
        id: String,
        token: String,
        serviceID: String,
        characteristicID: String,
        completion: (String?, ByteArray?) -> Unit
    ) {
        if (extraction.owns(id, token)) {
            completion("operationActive", null)
            return
        }
        val link = links[id]
        val gatt = gatts[id]
        if (link == null || link.token != token || link.opening != null ||
            gatt == null
        ) {
            completion("disconnected", null)
            return
        }
        if (link.writing != null || link.reading != null) {
            completion("writeBusy", null)
            return
        }
        val characteristic = gatt.getService(
            UUID.fromString(serviceID)
        )?.getCharacteristic(UUID.fromString(characteristicID))
        if (characteristic == null) {
            completion("gattUnavailable", null)
            return
        }
        link.reading = completion
        link.readID = characteristic.uuid
        link.deadline = LinkDeadline(now = SystemClock.elapsedRealtime(), timeout = 5000)
        try {
            if (!gatt.readCharacteristic(characteristic)) fail(id, "gattUnavailable")
        } catch (
            _: Exception
        ) {
            fail(id, "gattUnavailable")
        }
    }
    fun close(id: String, token: String, completion: (String?) -> Unit) {
        if (extraction.owns(id, token)) {
            completion("operationActive")
            return
        }
        if (links[id]?.token == token) finish(id, "disconnected")
        completion(null)
    }
    private fun fail(id: String, code: String) {
        val link = links[id] ?: return
        emit(mapOf("type" to "error", "id" to id, "token" to link.token, "code" to code))
        finish(id, code)
    }
    private fun finish(id: String, code: String) {
        val link = links.remove(id) ?: return
        extraction.disconnected(id, link.token)
        link.mtuFallback?.let { handler.removeCallbacks(it) }
        link.opening?.invoke(code)
        link.writing?.invoke(code)
        link.reading?.invoke(code, null)
        gatts.remove(id)?.let {
            try {
                it.disconnect()
                it.close()
            } catch (_: Exception) { }
        }
        emit(mapOf("type" to "disconnected", "id" to id, "token" to link.token))
    }

    /** Both supported families negotiate MTU before CCCD on Android. The PCM drops replies when
     *  MTU is requested after CCCD, so its original CCCD-first order is intentionally not used.
     *  The PCM requests its original 210 and settles 300ms; scales request 247. The 2s MTU
     *  callback fallback is retained. */
    private fun negotiateMtu(gatt: BluetoothGatt, link: Link) {
        if (!link.openingPlan.beginMtu()) return
        val id = gatt.device.address

        val fallback = Runnable {
            if (links[id]?.token == link.token) {
                link.openingPlan.settleMtu()
                afterMtu(gatt, link)
            }
        }
        link.mtuFallback = fallback
        handler.postDelayed(fallback, 2000)
        try {
            if (!gatt.requestMtu(link.mtu)) {
                link.openingPlan.settleMtu()
                link.mtuFallback?.let { handler.removeCallbacks(it) }
                afterMtu(gatt, link)
            }
        } catch (_: Exception) {
            link.openingPlan.settleMtu()
            link.mtuFallback?.let { handler.removeCallbacks(it) }
            afterMtu(gatt, link)
        }
    }
    private fun afterMtu(gatt: BluetoothGatt, link: Link) {
        if (link.openingPlan.afterMtu() == OpeningStep.Complete) {
            completeOpening(gatt, link)
        } else {
            subscribe(gatt, link)
        }
    }
    private fun completeOpening(gatt: BluetoothGatt, link: Link) {
        val id = gatt.device.address
        val completion = Runnable {
            if (links[id]?.token == link.token) {
                val opening = link.opening
                link.opening = null
                opening?.invoke(null)
            }
        }
        if (link.settleMs > 0) handler.postDelayed(completion, link.settleMs) else completion.run()
    }
    private fun subscribe(gatt: BluetoothGatt, link: Link) {
        if (link.openingPlan.subscribed) {
            completeOpening(gatt, link)
            return
        }
        val id = gatt.device.address
        val rx = gatt.getService(link.service)?.getCharacteristic(link.notify)
        val descriptor = rx?.getDescriptor(cccd)
        if (rx == null || descriptor == null) {
            fail(id, "gattUnavailable")
            return
        }
        try {
            if (!gatt.setCharacteristicNotification(rx, true)) {
                fail(id, "gattUnavailable")
                return
            }
            val value = if (rx.properties and BluetoothGattCharacteristic.PROPERTY_NOTIFY !=
                0
            ) {
                BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
            } else {
                BluetoothGattDescriptor.ENABLE_INDICATION_VALUE
            }
            val accepted = if (Build.VERSION.SDK_INT >=
                33
            ) {
                gatt.writeDescriptor(descriptor, value) == BluetoothStatusCodes.SUCCESS
            } else {
                descriptor.value = value
                gatt.writeDescriptor(descriptor)
            }
            if (!accepted) fail(id, "gattUnavailable")
        } catch (_: Exception) {
            fail(id, "pairingFailed")
        }
    }
    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            handler.post {
                if (stopped) return@post
                if (intent.action == BluetoothAdapter.ACTION_STATE_CHANGED) {
                    if (bluetoothState() !=
                        "poweredOn"
                    ) {
                        stopScan()
                        links.keys.toList().forEach { fail(it, bluetoothState()) }
                    }
                    adapterEvent()
                    return@post
                }
                val device = intent.getParcelableExtra<BluetoothDevice>(BluetoothDevice.EXTRA_DEVICE) ?: return@post
                if (!permitted()) return@post
                val link = links[device.address] ?: return@post
                if (link.opening == null || !link.waitingBond || !permitted()) return@post
                // Use the actual OS bond state rather than trusting broadcast extras.
                when (device.bondState) {
                    BluetoothDevice.BOND_BONDED -> {
                        link.waitingBond = false
                        gatts[device.address]?.let { negotiateMtu(it, link) }
                    }

                    BluetoothDevice.BOND_NONE -> fail(device.address, "pairingFailed")
                }
            }
        }
    }
    private fun withGatt(gatt: BluetoothGatt, action: () -> Unit) {
        handler.post {
            val id = gatts.entries.firstOrNull { it.value === gatt }?.key ?: return@post
            if (stopped) return@post
            try {
                if (permitted()) action() else fail(id, "unauthorized")
            } catch (_: SecurityException) {
                fail(id, "unauthorized")
            }
        }
    }
    private val callback = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) = withGatt(gatt) {
            val id = gatt.device.address
            if (status != BluetoothGatt.GATT_SUCCESS) {
                fail(id, "connectionFailed")
            } else if (newState ==
                BluetoothProfile.STATE_CONNECTED
            ) {
                if (!gatt.discoverServices()) fail(id, "gattUnavailable")
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                finish(id, "disconnected")
            }
        }
        override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) = withGatt(gatt) {
            val id = gatt.device.address
            val link = links[id] ?: return@withGatt
            val tx = gatt.getService(link.service)?.getCharacteristic(link.writeID)
            val rx = gatt.getService(link.service)?.getCharacteristic(link.notify)
            val writeMask =
                BluetoothGattCharacteristic.PROPERTY_WRITE or BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE
            val notifyMask =
                BluetoothGattCharacteristic.PROPERTY_NOTIFY or BluetoothGattCharacteristic.PROPERTY_INDICATE
            if (status != BluetoothGatt.GATT_SUCCESS || tx == null || rx == null || tx.properties and writeMask == 0 ||
                rx.properties and notifyMask == 0
            ) {
                fail(id, "gattUnavailable")
                return@withGatt
            }
            link.tx = tx
            if (link.requiresBond && gatt.device.bondState != BluetoothDevice.BOND_BONDED) {
                link.deadline = LinkDeadline(now = SystemClock.elapsedRealtime(), timeout = 60000)
                link.waitingBond = true
                emit(mapOf("type" to "phase", "id" to id, "token" to link.token, "phase" to "pairing"))
                if (gatt.device.bondState != BluetoothDevice.BOND_BONDING &&
                    !gatt.device.createBond()
                ) {
                    fail(id, "pairingFailed")
                }
            } else {
                negotiateMtu(gatt, link)
            }
        }
        override fun onMtuChanged(gatt: BluetoothGatt, mtu: Int, status: Int) = withGatt(gatt) {
            val id = gatt.device.address
            val link = links[id] ?: return@withGatt
            if (!link.openingPlan.settleMtu()) return@withGatt
            link.mtuFallback?.let { handler.removeCallbacks(it) }
            afterMtu(gatt, link)
        }
        override fun onDescriptorWrite(gatt: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) =
            withGatt(gatt) {
                if (descriptor.uuid != cccd) return@withGatt
                val id = gatt.device.address
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    fail(id, "pairingFailed")
                } else {
                    val link = links[id] ?: return@withGatt
                    if (link.openingPlan.settleSubscription() == OpeningStep.Complete) {
                        completeOpening(gatt, link)
                    } else {
                        negotiateMtu(gatt, link)
                    }
                }
            }
        override fun onCharacteristicRead(
            gatt: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            value: ByteArray,
            status: Int
        ) = withGatt(gatt) {
            val link = links[gatt.device.address] ?: return@withGatt
            if (characteristic.uuid != link.readID) return@withGatt
            if (status != BluetoothGatt.GATT_SUCCESS) {
                fail(gatt.device.address, "gattUnavailable")
            } else {
                val completion = link.reading
                link.reading = null
                link.readID = null
                completion?.invoke(null, value.copyOf())
            }
        }
        override fun onCharacteristicRead(
            gatt: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            status: Int
        ) {
            if (Build.VERSION.SDK_INT <
                33
            ) {
                onCharacteristicRead(gatt, characteristic, characteristic.value?.copyOf() ?: byteArrayOf(), status)
            }
        }
        override fun onCharacteristicWrite(
            gatt: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            status: Int
        ) = withGatt(gatt) {
            if (characteristic.uuid != links[gatt.device.address]?.writeID) return@withGatt
            val id = gatt.device.address
            if (status != BluetoothGatt.GATT_SUCCESS) {
                fail(id, "gattUnavailable")
            } else {
                val completion = links[id]?.writing
                links[id]?.writing = null
                completion?.invoke(null)
            }
        }
        override fun onCharacteristicChanged(
            gatt: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            value: ByteArray
        ) {
            val receivedMs = SystemClock.elapsedRealtimeNanos() / 1000000.0
            val bytes = value.copyOf()
            withGatt(gatt) {
                if (characteristic.uuid == links[gatt.device.address]?.notify) {
                    links[gatt.device.address]?.let { link ->
                        extraction.data(gatt.device.address, link.token, bytes, receivedMs)
                        emit(
                            mapOf(
                                "type" to "data",
                                "id" to gatt.device.address,
                                "token" to link.token,
                                "bytes" to bytes.map { it.toInt() and 255 }
                            )
                        )
                    }
                }
            }
        }
        override fun onCharacteristicChanged(gatt: BluetoothGatt, characteristic: BluetoothGattCharacteristic) {
            if (Build.VERSION.SDK_INT <
                33
            ) {
                onCharacteristicChanged(gatt, characteristic, characteristic.value?.copyOf() ?: byteArrayOf())
            }
        }
    }
    private val tick = object : Runnable {
        override fun run() {
            if (stopped) return
            links.toMap().forEach { (id, link) ->
                if ((link.opening != null || link.writing != null || link.reading != null) &&
                    link.deadline.expired(SystemClock.elapsedRealtime())
                ) {
                    fail(id, "timeout")
                }
            }
            handler.postDelayed(this, 1000)
        }
    }
    init {
        val filter = IntentFilter().apply {
            addAction(BluetoothDevice.ACTION_BOND_STATE_CHANGED)
            addAction(BluetoothAdapter.ACTION_STATE_CHANGED)
        }
        if (Build.VERSION.SDK_INT >=
            33
        ) {
            context.registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
        } else {
            context.registerReceiver(receiver, filter)
        }
        handler.post(tick)
    }
    fun shutdown() {
        extraction.shutdown()
        stopScan()
        links.keys.toList().forEach { finish(it, "disconnected") }
        stopped = true
        handler.removeCallbacksAndMessages(null)
        context.unregisterReceiver(receiver)
        thread.quitSafely()
    }
}
