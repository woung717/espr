import CoreBluetooth
import Foundation

/// Native BLE owner. Rust owns the automatic extraction critical path.
final class DeviceCentral: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    typealias Completion = (String?) -> Void
    let queue = DispatchQueue(label: "com.espr.device-session")
    var changed: ([String: Any]) -> Void = { _ in }
    private var central: CBCentralManager!
    private var peripherals: [String: CBPeripheral] = [:]
    private var links: [String: Link] = [:]
    private var scanning = false
    private var scanGeneration = 0
    private lazy var extraction = NativeExtraction(
        queue: queue,
        directory: FileManager.default
            .urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("extraction-rust-v1"),
        send: { [weak self] id, token, bytes, completion in
            guard let self else { completion("deviceUnavailable"); return }; rawWrite(
                id: id,
                token: token,
                bytes: bytes,
                completion: completion
            )
        },
        changed: { [weak self] event in self?.emit(event) }
    )
    func startExtraction(_ text: String, completion: @escaping Completion) {
        guard let data = text.data(using: .utf8),
              let value = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        else { completion("invalidSetting"); return }
        for role in ["machine", "scale"] {
            guard let id = value[role + "Id"] as? String,
                  let token = value[role + "Token"] as? String, let link = links[id],
                  LinkTokenCheck.isCurrent(link.token, requestedToken: token), link.opening == nil,
                  link.closing == nil,
                  link.writing == nil,
                  link.reading == nil else { completion("deviceUnavailable"); return }
        }
        extraction.start(text, completion: completion)
    }

    func stopExtraction(_ reason: String, completion: @escaping Completion) {
        extraction.stop(
            reason,
            completion: completion
        )
    }

    func saveFailedExtractionRecord(
        _ id: String,
        completion: @escaping (String?, String?) -> Void
    ) {
        extraction.saveFailedRecord(id, completion: completion)
    }

    func setExtractionLearningInclusion(
        _ id: String,
        included: Bool,
        completion: @escaping (String?, String?) -> Void
    ) {
        extraction.setLearningInclusion(id, included: included, completion: completion)
    }

    func deleteExtractionRecord(
        _ id: String,
        legacyModels: String,
        completion: @escaping (String?, String?) -> Void
    ) {
        extraction.deleteRecord(id, legacyModels: legacyModels, completion: completion)
    }

    func retrainExtractionModels(
        _ records: String,
        completion: @escaping (String?, String?) -> Void
    ) {
        extraction.retrain(records, completion: completion)
    }

    func backgroundExtraction() {
        extraction.stop("background")
    }

    var extractionSnapshot: String {
        extraction.snapshot
    }

    func extractionHistory(_ completion: @escaping (String?, String?) -> Void) {
        extraction.history(completion)
    }

    func extractionRecord(_ id: String, completion: @escaping (String?, String?) -> Void) {
        extraction.record(
            id,
            completion: completion
        )
    }

    private final class Link {
        let service: CBUUID
        let notify: CBUUID
        let writeID: CBUUID
        var reading: ((String?, [UInt8]?) -> Void)?
        var readID: CBUUID?
        let token: String
        let requiresBond: Bool
        let probe: [UInt8]
        var informationReady: Bool
        var notificationsReady = false
        var probing = false
        var tx: CBCharacteristic?
        var opening: Completion?
        var writing: Completion?
        var closing: Completion?
        var deadline = LinkDeadline(now: ProcessInfo.processInfo.systemUptime, timeout: 10)
        init(
            token: String,
            requiresBond: Bool,
            probe: [UInt8],
            profile: [String: String],
            completion: @escaping Completion
        ) {
            informationReady = CBUUID(string: profile["service"]!) != CBUUID(string: "181D")
            service = CBUUID(string: profile["service"]!)
            notify = CBUUID(string: profile["notify"]!)
            writeID = CBUUID(string: profile["write"]!)
            self.token = token; self.requiresBond = requiresBond; self
                .probe = probe; opening = completion
        }
    }

    private var timer: DispatchSourceTimer?
    override init() {
        super.init()
        central = CBCentralManager(delegate: self, queue: queue)
        let clock = DispatchSource.makeTimerSource(queue: queue)
        clock.schedule(deadline: .now() + 1, repeating: 1)
        clock.setEventHandler { [weak self] in
            guard let self else { return }
            for (id, link) in links
                where link.opening != nil || link.writing != nil || link.reading != nil || link
                .closing != nil
            {
                if link.deadline.expired(at: ProcessInfo.processInfo.systemUptime) {
                    if let completion = link.closing {
                        link.closing = nil
                        completion("timeout")
                    } else {
                        self.fail(id, "timeout")
                    }
                }
            }
        }
        clock.resume(); timer = clock
    }

    var snapshot: [String: Any] {
        ["scanning": scanning, "bluetoothState": bluetoothState]
    }

    private var bluetoothState: String {
        switch central.state {
        case .poweredOn: "poweredOn"
        case .poweredOff: "poweredOff"
        case .unauthorized: "unauthorized"
        case .unsupported: "unsupported"
        default: "unknown"
        }
    }

    private func emit(_ event: [String: Any]) {
        changed(event)
    }

    private func adapterEvent() {
        emit([
            "type": "adapter",
            "scanning": scanning,
            "bluetoothState": bluetoothState,
        ])
    }

    func scan() {
        guard central.state == .poweredOn else { adapterEvent(); return }
        stopScan(); scanning = true; scanGeneration += 1
        let generation = scanGeneration
        central.scanForPeripherals(
            withServices: nil,
            options: [CBCentralManagerScanOptionAllowDuplicatesKey: false]
        )
        adapterEvent()
        queue.asyncAfter(deadline: .now() + 15) { [weak self] in
            guard let self, scanGeneration == generation else { return }; stopScan()
        }
    }

    func stopScan() {
        central.stopScan(); scanning = false; scanGeneration += 1; adapterEvent()
    }

    func open(
        id: String,
        requiresBond: Bool,
        token: String,
        pairingProbe: [UInt8],
        profile: [String: String],
        completion: @escaping Completion
    ) {
        guard central.state == .poweredOn else { completion(bluetoothState); return }
        guard links[id] == nil else { completion("connectionBusy"); return }
        if peripherals[id] == nil, let uuid = UUID(uuidString: id) {
            peripherals[id] = central.retrievePeripherals(withIdentifiers: [uuid]).first
        }
        guard let peripheral = peripherals[id],
              peripheral.state == .disconnected else { completion("deviceUnavailable"); return }
        stopScan()
        links[id] = Link(
            token: token,
            requiresBond: requiresBond,
            probe: pairingProbe,
            profile: profile,
            completion: completion
        )
        peripheral.delegate = self; central.connect(peripheral)
    }

    func write(id: String, token: String, bytes: [UInt8], completion: @escaping Completion) {
        guard !extraction.owns(id, token) else { completion("operationActive"); return }
        rawWrite(id: id, token: token, bytes: bytes, completion: completion)
    }

    private func rawWrite(
        id: String,
        token: String,
        bytes: [UInt8],
        completion: @escaping Completion
    ) {
        guard let link = links[id], LinkTokenCheck.isCurrent(link.token, requestedToken: token),
              link.opening == nil, link.closing == nil,
              let peripheral = peripherals[id], let tx = link.tx,
              peripheral.state == .connected else { completion("disconnected"); return }
        guard link.writing == nil, link.reading == nil else { completion("writeBusy"); return }
        guard bytes.count <= peripheral.maximumWriteValueLength(for: .withResponse)
        else { completion("frameTooLarge"); return }
        link.writing = completion; link.deadline = LinkDeadline(
            now: ProcessInfo.processInfo.systemUptime,
            timeout: 5
        )
        if tx.properties.contains(.write) {
            peripheral.writeValue(
                Data(bytes),
                for: tx,
                type: .withResponse
            )
        } else if tx.properties.contains(.writeWithoutResponse),
                  peripheral.canSendWriteWithoutResponse
        {
            peripheral.writeValue(Data(bytes), for: tx, type: .withoutResponse)
            link.writing = nil; completion(nil)
        } else {
            fail(id, "gattUnavailable")
        }
    }

    func read(
        id: String,
        token: String,
        service: String,
        characteristic: String,
        completion: @escaping (String?, [UInt8]?) -> Void
    ) {
        guard !extraction.owns(id, token) else { completion("operationActive", nil); return }
        guard let link = links[id], LinkTokenCheck.isCurrent(link.token, requestedToken: token),
              link.opening == nil, link.closing == nil,
              let peripheral = peripherals[id]
        else { completion(
            "disconnected",
            nil
        ); return }
        guard link.reading == nil, link.writing == nil else { completion("writeBusy", nil); return }
        guard let found = peripheral.services?.first(where: { $0.uuid == CBUUID(string: service) })?
            .characteristics?.first(where: { $0.uuid == CBUUID(string: characteristic) })
        else { completion(
            "gattUnavailable",
            nil
        ); return }
        link.readID = found.uuid; link.reading = completion
        link.deadline = LinkDeadline(now: ProcessInfo.processInfo.systemUptime, timeout: 5)
        peripheral.readValue(for: found)
    }

    func close(id: String, token: String, completion: @escaping Completion) {
        guard !extraction.owns(id, token) else { completion("operationActive"); return }
        guard let link = links[id], LinkTokenCheck.isCurrent(link.token, requestedToken: token),
              let peripheral = peripherals[id] else { completion(nil); return }
        guard link.closing == nil else { completion("connectionBusy"); return }
        let opening = link.opening; link.opening = nil; opening?("disconnected")
        let writing = link.writing; link.writing = nil; writing?("disconnected")
        let reading = link.reading; link.reading = nil; reading?("disconnected", nil)
        link.closing = completion
        link.deadline = LinkDeadline(now: ProcessInfo.processInfo.systemUptime, timeout: 5)
        if peripheral.state == .disconnected {
            links.removeValue(forKey: id); completion(nil)
        } else {
            central.cancelPeripheralConnection(peripheral)
        }
    }

    private func fail(_ id: String, _ code: String) {
        guard let link = links[id] else { return }
        emit(["type": "error", "id": id, "token": link.token, "code": code])
        let opening = link.opening; link.opening = nil; opening?(code)
        let writing = link.writing; link.writing = nil; writing?(code)
        let reading = link.reading; link.reading = nil; reading?(code, nil)
        if let peripheral = peripherals[id] {
            central.cancelPeripheralConnection(peripheral)
        }
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if central.state != .poweredOn {
            scanning = false
            for id in Array(links.keys) {
                fail(id, bluetoothState)
            }
        }
        adapterEvent()
    }

    func centralManager(
        _: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        let id = peripheral.identifier.uuidString; peripherals[id] = peripheral
        let manufacturer =
            Array(advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data ?? Data())
        let services = advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? []
        var value: [String: Any] = ["type": "discovery", "id": id,
                                    "name": advertisementData[
                                        CBAdvertisementDataLocalNameKey
                                    ] as? String ??
                                        peripheral.name ?? "Bluetooth device",
                                    "rssi": RSSI.intValue,
                                    "services": services.map { $0.uuidString.lowercased() }]
        if manufacturer.count >= 2, manufacturer[0] == 255, manufacturer[1] == 255 {
            value["manufacturer"] = Array(manufacturer.dropFirst(2))
        }
        emit(value)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard links[peripheral.identifier.uuidString]?.closing == nil
        else { central.cancelPeripheralConnection(peripheral); return }
        guard let link = links[peripheral.identifier.uuidString] else { return }
        peripheral.discoverServices([link.service, CBUUID(string: "180A")])
    }

    func centralManager(
        _: CBCentralManager,
        didFailToConnect peripheral: CBPeripheral,
        error _: Error?
    ) {
        let id = peripheral.identifier.uuidString; fail(id, "connectionFailed")
        let closing = links.removeValue(forKey: id)?.closing; closing?(nil)
    }

    func centralManager(
        _: CBCentralManager,
        didDisconnectPeripheral peripheral: CBPeripheral,
        error _: Error?
    ) {
        let id = peripheral.identifier.uuidString
        guard let link = links.removeValue(forKey: id) else { return }
        extraction.disconnected(id, token: link.token)
        link.reading?("disconnected", nil)
        link.opening?("disconnected"); link.writing?("disconnected"); link.closing?(nil)
        emit(["type": "disconnected", "id": id, "token": link.token])
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        let id = peripheral.identifier.uuidString
        guard let link = links[id], error == nil,
              let found = peripheral.services?.first(where: { $0.uuid == link.service })
        else { fail(
            id,
            "gattUnavailable"
        ); return }
        peripheral.discoverCharacteristics([link.notify, link.writeID], for: found)
        if let info = peripheral.services?.first(where: { $0.uuid == CBUUID(string: "180A") }) {
            peripheral.discoverCharacteristics(nil, for: info)
        }
    }

    func peripheral(
        _ peripheral: CBPeripheral,
        didDiscoverCharacteristicsFor service: CBService,
        error: Error?
    ) {
        let id = peripheral.identifier.uuidString
        if let link = links[id], service.uuid == CBUUID(string: "180A") {
            guard error == nil else { fail(id, "gattUnavailable"); return }
            link.informationReady = true
            if link.notificationsReady {
                finishOpening(id, link)
            }
            return
        }
        guard let link = links[id], service.uuid == link.service,
              link.opening != nil else { return }
        guard error == nil,
              let rx = service.characteristics?.first(where: { $0.uuid == link.notify }),
              let tx = service.characteristics?.first(where: { $0.uuid == link.writeID }),
              rx.properties.contains(.notify) || rx.properties.contains(.indicate),
              tx.properties.contains(.write) || tx.properties.contains(.writeWithoutResponse)
        else { fail(
            id,
            "gattUnavailable"
        ); return }
        link.tx = tx
        if link.requiresBond {
            link.deadline = LinkDeadline(now: ProcessInfo.processInfo.systemUptime, timeout: 60)
            emit(["type": "phase", "id": id, "token": link.token, "phase": "pairing"])
        }
        // Protected CCCD/GATT access is paired by CoreBluetooth; there is no public createBond API.
        peripheral.setNotifyValue(true, for: rx)
    }

    func peripheral(
        _ peripheral: CBPeripheral,
        didUpdateNotificationStateFor characteristic: CBCharacteristic,
        error: Error?
    ) {
        let id = peripheral.identifier.uuidString
        guard let link = links[id], characteristic.uuid == link.notify,
              link.opening != nil else { return }
        guard error == nil, characteristic.isNotifying else { fail(id, "pairingFailed"); return }
        let action = LinkOpeningPolicy.actionAfterNotifications(
            requiresBond: link.requiresBond,
            probe: link.probe,
            hasWriteCharacteristic: link.tx != nil
        )
        if action == .writeProbe, let tx = link.tx {
            link.probing = true
            link.deadline = LinkDeadline(now: ProcessInfo.processInfo.systemUptime, timeout: 60)
            // The existing driver encodes this read-only probe. Protected writes may trigger
            // pairing.
            let mode: CBCharacteristicWriteType = tx.properties
                .contains(.write) ? .withResponse : .withoutResponse
            peripheral.writeValue(Data(link.probe), for: tx, type: mode)
        } else {
            finishOpening(id, link)
        }
    }

    private func finishOpening(_ id: String, _ link: Link) {
        link.probing = false
        link.notificationsReady = true
        guard link.informationReady else { return }
        queue.asyncAfter(deadline: .now() + 0.1) { [weak self, weak link] in
            guard let self, let link, links[id] === link, link.closing == nil else { return }
            let completion = link.opening
            link.opening = nil
            completion?(nil)
        }
    }

    func peripheral(
        _ peripheral: CBPeripheral,
        didUpdateValueFor characteristic: CBCharacteristic,
        error: Error?
    ) {
        let receivedMs = ProcessInfo.processInfo.systemUptime * 1000
        let id = peripheral.identifier.uuidString
        if let link = links[id], link.readID == characteristic.uuid, let completion = link.reading {
            link.reading = nil; link.readID = nil
            completion(
                error == nil ? nil : "gattUnavailable",
                characteristic.value.map { Array($0) }
            ); return
        }
        guard let link = links[id], characteristic.uuid == link.notify,
              link.closing == nil else { return }
        guard error == nil,
              let bytes = characteristic.value else { fail(id, "gattUnavailable"); return }
        if link.probing, let tx = link.tx,
           !tx.properties.contains(.write)
        {
            finishOpening(id, link)
        }
        extraction.receive(id, token: link.token, bytes: Array(bytes), receivedMs: receivedMs)
        emit(["type": "data", "id": id, "token": link.token, "bytes": Array(bytes)])
    }

    func peripheral(
        _ peripheral: CBPeripheral,
        didWriteValueFor characteristic: CBCharacteristic,
        error: Error?
    ) {
        let id = peripheral.identifier.uuidString
        guard let link = links[id], characteristic.uuid == link.writeID else { return }
        guard error == nil else { fail(id, "pairingFailed"); return }
        if link.probing {
            finishOpening(id, link); return
        }
        let completion = link.writing; link.writing = nil; completion?(nil)
    }

    func shutdown() {
        extraction.shutdown()
        timer?.cancel(); timer = nil; central.stopScan()
        for id in Array(links.keys) {
            fail(id, "disconnected")
        }
    }
}
