import CoreBluetooth
import Foundation

/// OS-only BLE transport. Device protocols are implemented by the TypeScript driver packages.
final class DeviceCentral: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    typealias Completion = (String?) -> Void
    let queue = DispatchQueue(label: "com.espr.device-session")
    var changed: ([String: Any]) -> Void = { _ in }
    private var central: CBCentralManager!
    private var peripherals: [String: CBPeripheral] = [:]
    private var links: [String: Link] = [:]
    private var scanning = false
    private var scanGeneration = 0
    private let service = CBUUID(string: "FFF0")
    private let notify = CBUUID(string: "FFF1")
    private let writeID = CBUUID(string: "FFF2")

    private final class Link {
        let token: String
        let requiresBond: Bool
        let probe: [UInt8]
        var probing = false
        var tx: CBCharacteristic?
        var opening: Completion?
        var writing: Completion?
        var closing: Completion?
        var deadline = ProcessInfo.processInfo.systemUptime + 10
        init(token: String, requiresBond: Bool, probe: [UInt8], completion: @escaping Completion) {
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
                where link.opening != nil || link.writing != nil || link.closing != nil
            {
                if ProcessInfo.processInfo.systemUptime >= link
                    .deadline
                {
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
            completion: completion
        )
        peripheral.delegate = self; central.connect(peripheral)
    }

    func write(id: String, token: String, bytes: [UInt8], completion: @escaping Completion) {
        guard let link = links[id], link.token == token, link.opening == nil, link.closing == nil,
              let peripheral = peripherals[id], let tx = link.tx,
              peripheral.state == .connected else { completion("disconnected"); return }
        guard link.writing == nil else { completion("writeBusy"); return }
        guard bytes.count <= peripheral.maximumWriteValueLength(for: .withResponse)
        else { completion("frameTooLarge"); return }
        link.writing = completion; link.deadline = ProcessInfo.processInfo.systemUptime + 5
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

    func close(id: String, token: String, completion: @escaping Completion) {
        guard let link = links[id], link.token == token,
              let peripheral = peripherals[id] else { completion(nil); return }
        guard link.closing == nil else { completion("connectionBusy"); return }
        let opening = link.opening; link.opening = nil; opening?("disconnected")
        let writing = link.writing; link.writing = nil; writing?("disconnected")
        link.closing = completion
        link.deadline = ProcessInfo.processInfo.systemUptime + 5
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
        peripheral.discoverServices([service])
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
        link.opening?("disconnected"); link.writing?("disconnected"); link.closing?(nil)
        emit(["type": "disconnected", "id": id, "token": link.token])
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        let id = peripheral.identifier.uuidString
        guard error == nil,
              let found = peripheral.services?.first(where: { $0.uuid == service })
        else { fail(
            id,
            "gattUnavailable"
        ); return }
        peripheral.discoverCharacteristics([notify, writeID], for: found)
    }

    func peripheral(
        _ peripheral: CBPeripheral,
        didDiscoverCharacteristicsFor service: CBService,
        error: Error?
    ) {
        let id = peripheral.identifier.uuidString
        guard let link = links[id], link.opening != nil else { return }
        guard error == nil, let rx = service.characteristics?.first(where: { $0.uuid == notify }),
              let tx = service.characteristics?.first(where: { $0.uuid == writeID }),
              rx.properties.contains(.notify) || rx.properties.contains(.indicate),
              tx.properties.contains(.write) || tx.properties.contains(.writeWithoutResponse)
        else { fail(
            id,
            "gattUnavailable"
        ); return }
        link.tx = tx
        if link.requiresBond {
            link.deadline = ProcessInfo.processInfo.systemUptime + 60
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
        guard characteristic.uuid == notify, let link = links[id],
              link.opening != nil else { return }
        guard error == nil, characteristic.isNotifying else { fail(id, "pairingFailed"); return }
        if link.requiresBond, !link.probe.isEmpty, let tx = link.tx {
            link.probing = true
            link.deadline = ProcessInfo.processInfo.systemUptime + 60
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
        let id = peripheral.identifier.uuidString
        guard characteristic.uuid == notify, let link = links[id],
              link.closing == nil else { return }
        guard error == nil,
              let bytes = characteristic.value else { fail(id, "gattUnavailable"); return }
        if link.probing, let tx = link.tx,
           !tx.properties.contains(.write)
        {
            finishOpening(id, link)
        }
        emit(["type": "data", "id": id, "token": link.token, "bytes": Array(bytes)])
    }

    func peripheral(
        _ peripheral: CBPeripheral,
        didWriteValueFor characteristic: CBCharacteristic,
        error: Error?
    ) {
        let id = peripheral.identifier.uuidString
        guard characteristic.uuid == writeID, let link = links[id] else { return }
        guard error == nil else { fail(id, "pairingFailed"); return }
        if link.probing {
            finishOpening(id, link); return
        }
        let completion = link.writing; link.writing = nil; completion?(nil)
    }

    func shutdown() {
        timer?.cancel(); timer = nil; central.stopScan()
        for id in Array(links.keys) {
            fail(id, "disconnected")
        }
    }
}
