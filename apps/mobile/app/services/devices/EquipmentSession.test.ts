import { crc16 } from "@espr/blackmirror-ble"
import { encodeFrame } from "@espr/happygo-ble"

import { EquipmentSession, type SavedDevice } from "./EquipmentSession"
import type {
  BleEvent,
  NativeBle,
  GattProfile,
  LinkOptions,
} from "../../../modules/device-session/NativeBle"

class NativePeer implements NativeBle {
  listeners = new Set<(event: BleEvent) => void>()
  links = new Map<string, string>()
  profiles: Array<{
    id: string
    requiresBond: boolean
    gatt: GattProfile
    options: LinkOptions
  }> = []
  written: number[][] = []
  pairingProbes: number[][] = []
  bondGate?: Promise<void>
  failBond = false
  wrongModel = false
  unit = 0
  appointment = [0, 8, 30, 0, 0, 1]
  requiresClock = false
  clockSynced = false
  machineState = 0
  ignoreWork = false
  workParameters = [1, 2, 0, 10, 3, 0, 10]
  target = 140
  temperatureMin = 100
  temperatureMax = 200
  reportedMachine = "PCM03SMAX"
  reportedScale = "TES016"
  emit(event: BleEvent) {
    for (const listener of this.listeners) listener(event)
  }
  addListener(_event: "onEvent", listener: (event: BleEvent) => void) {
    this.listeners.add(listener)
    return {
      remove: () => {
        this.listeners.delete(listener)
      },
    }
  }
  async getState() {
    return { scanning: false, bluetoothState: "poweredOn" as const }
  }
  async scan() {}
  async stopScan() {}
  async open(
    id: string,
    requiresBond: boolean,
    token: string,
    pairingProbe: number[],
    gatt: GattProfile,
    options: LinkOptions,
  ) {
    this.profiles.push({ id, requiresBond, gatt, options })
    this.links.set(id, token)
    if (requiresBond) {
      this.pairingProbes.push(pairingProbe)
      this.emit({ type: "phase", id, token, phase: "pairing" })
      if (this.failBond) throw Object.assign(new Error("pairingFailed"), { code: "pairingFailed" })
      await this.bondGate
    }
  }
  async read(
    _id: string,
    _token: string,
    _service: string,
    _characteristic: string,
  ): Promise<number[]> {
    return []
  }
  async close(id: string, token: string) {
    if (this.links.get(id) === token) this.links.delete(id)
  }
  data(id: string, bytes: number[]) {
    this.emit({ type: "data", id, token: this.links.get(id)!, bytes })
  }
  report(id: string, code: number, payload: number[]) {
    const data = [165, 90, 2, code, 0, payload.length, ...payload]
    const crc = crc16(Uint8Array.from(data))
    this.data(id, [...data, crc >> 8, crc & 255])
  }
  ack(id: string, code: number) {
    const data = [165, 90, 3, code, 0, 1, 1]
    const crc = crc16(Uint8Array.from(data))
    this.data(id, [...data, crc >> 8, crc & 255])
  }
  async write(id: string, _token: string, bytes: number[]) {
    this.written.push(bytes)
    if (bytes[0] === 127) {
      const code = bytes[4]
      if (code === 4) this.clockSynced = true
      if (code === 0 && this.requiresClock && !this.clockSynced) return
      if (code === 0x23) this.appointment = bytes.slice(5)
      if (code === 0x18) {
        this.workParameters[0] = bytes[5]
        this.workParameters[1] = bytes[6]
        this.workParameters[4] = bytes[7]
        if (bytes.length > 8) this.workParameters[7] = bytes[8]
      }
      if (code === 2 && !this.ignoreWork) this.machineState = bytes[6] ? [1, 5, 3][bytes[5]] : 0
      if (code === 0x16) this.target = bytes[5]
      const project = this.wrongModel ? "unknown" : this.reportedMachine
      const payload =
        code === 8
          ? [0, 1, 65, 1, 66, project.length, ...Array.from(project, (c) => c.charCodeAt(0))]
          : code === 0
            ? [0, 50, 0, 60, this.machineState, 0]
            : code === 0x15
              ? [this.temperatureMin, this.temperatureMax, this.target]
              : code === 0x17
                ? this.workParameters
                : code === 0x24
                  ? this.appointment
                  : [1]
      this.data(id, [...encodeFrame(code, payload, 126)])
    } else {
      const code = bytes[3]
      if (bytes[2] === 3) {
        this.ack(id, code)
        return
      }
      const payload =
        code === 19
          ? Array.from(this.wrongModel ? "TES017" : this.reportedScale, (c) => c.charCodeAt(0))
          : code === 6
            ? [this.unit]
            : code === 5
              ? [3, 90]
              : code === 8
                ? [1, 0]
                : code === 0x18
                  ? [10]
                  : [1]
      this.report(id, code, payload)
    }
  }
  discover(id: string, kind: "machine" | "scale") {
    this.emit({
      type: "discovery",
      id,
      name: kind === "machine" ? "Hi-t-1" : "Scale",
      rssi: -40,
      services: ["fff0"],
      manufacturer: kind === "scale" ? [1, 2] : undefined,
    })
  }
}
function setup() {
  const native = new NativePeer()
  let saved: SavedDevice[] = []
  const store = {
    load: () => saved,
    save: jest.fn((records: SavedDevice[]) => {
      saved = records
    }),
  }
  const session = new EquipmentSession(native, store)
  return { native, store, session }
}

test("registration uses the real machine driver and saves only verified state", async () => {
  const { native, store, session } = setup()
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  const snapshot = await session.getState()
  expect(native.profiles[0]).toMatchObject({
    requiresBond: false,
    options: { mtu: 210, settleMs: 300 },
  })
  expect(native.written[0]).toEqual([127, 0, 5, 140, 8])
  expect(snapshot.devices[0]).toMatchObject({
    registered: true,
    state: "ready",
    temperature: 60,
    battery: 50,
  })
  expect(store.save).toHaveBeenCalledTimes(1)
  await session.dispose()
})

test("a transient first connection failure retries without a failed state", async () => {
  const { native, session } = setup()
  let opens = 0
  const originalOpen = native.open.bind(native)
  native.open = async (id, bond, token, probe, gatt, options) => {
    opens += 1
    if (opens === 1)
      throw Object.assign(new Error("connectionFailed"), { code: "connectionFailed" })
    return originalOpen(id, bond, token, probe, gatt, options)
  }
  native.discover("machine", "machine")
  const registering = session.register("machine", "PCM03SMAX")
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect((await session.getState()).devices[0].state).toBe("connecting")
  await registering
  expect(opens).toBe(2)
  expect((await session.getState()).devices[0]).toMatchObject({
    registered: true,
    state: "ready",
  })
  await session.dispose()
})

test("scale protocol initialization waits for native bond readiness", async () => {
  const { native, store, session } = setup()
  let bonded!: () => void
  native.bondGate = new Promise((resolve) => {
    bonded = resolve
  })
  native.discover("scale", "scale")
  const registering = session.register("scale", "BASIC3")
  await new Promise((resolve) => setTimeout(resolve, 5))
  expect((await session.getState()).devices[0].state).toBe("pairing")
  expect(native.written).toEqual([])
  expect(native.pairingProbes).toEqual([[165, 90, 2, 19, 0, 0, 158, 176]])
  expect(native.profiles[0]).toMatchObject({
    requiresBond: true,
    options: { mtu: 247, settleMs: 0 },
  })
  expect(store.save).not.toHaveBeenCalled()
  bonded()
  await registering
  expect((await session.getState()).devices[0]).toMatchObject({
    registered: true,
    state: "ready",
    battery: 90,
  })
  native.report("scale", 1, [0, 0, 1, 104, 0, 25, 0, 42, 0])
  expect((await session.getState()).devices[0]).toMatchObject({
    weightGrams: 36,
    flowGramsPerSecond: 2.5,
    timerSeconds: 42,
  })
  await session.dispose()
})

test("native pairing refusal never saves a registration or sends protocol commands", async () => {
  const { native, store, session } = setup()
  native.failBond = true
  native.discover("scale", "scale")
  await session.register("scale", "BASIC3")
  expect(store.save).not.toHaveBeenCalled()
  expect(native.written).toEqual([])
  expect((await session.getState()).error).toBe("pairingFailed")
  await session.dispose()
})

test("unconfirmed machine identity cannot be persisted", async () => {
  const { native, store, session } = setup()
  native.wrongModel = true
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  expect(store.save).not.toHaveBeenCalled()
  expect((await session.getState()).error).toBe("modelMismatch")
  await session.dispose()
})

test("a disconnected scale cannot tear down a machine or publish old-session measurements", async () => {
  const { native, session } = setup()
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  native.discover("scale", "scale")
  await session.register("scale", "BASIC3")
  const token = native.links.get("scale")!
  native.emit({ type: "disconnected", id: "scale", token })
  await new Promise((resolve) => setTimeout(resolve, 5))
  native.report("scale", 1, [0, 0, 1, 104, 0, 25, 0, 42, 0])
  const devices = (await session.getState()).devices
  expect(devices.find((d) => d.id === "machine")).toMatchObject({ state: "ready", temperature: 60 })
  expect(devices.find((d) => d.id === "scale")).toMatchObject({
    state: "disconnected",
    weightGrams: null,
  })
  await session.dispose()
})

test("failed persistence does not mark a new device registered", async () => {
  const { native, store, session } = setup()
  store.save.mockImplementation(() => {
    throw new Error("disk full")
  })
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  expect((await session.getState()).devices[0]).toMatchObject({
    registered: false,
    state: "failed",
  })
  expect((await session.getState()).error).toBe("storageFailed")
  await session.dispose()
})

test.each(["PCM03", "PCM03S", "PCM03SPRO", "PCM03SMAX"] as const)(
  "registers the supported %s machine through the real driver",
  async (model) => {
    const { native, session } = setup()
    native.reportedMachine = model
    native.discover("machine", "machine")
    await session.register("machine", model)
    expect((await session.getState()).devices[0]).toMatchObject({
      registered: true,
      model,
      state: "ready",
    })
    await session.dispose()
  },
)

test.each([
  ["DOT", "TES017"],
  ["BASIC3", "TES016"],
  ["ESPRO", "TES015"],
] as const)("registers the supported %s scale through the real driver", async (model, firmware) => {
  const { native, session } = setup()
  native.reportedScale = firmware
  native.discover("scale", "scale")
  await session.register("scale", model)
  expect((await session.getState()).devices[0]).toMatchObject({
    registered: true,
    model,
    state: "ready",
  })
  await session.dispose()
})

test("concurrent requests cannot open two machines", async () => {
  const { native, session } = setup()
  native.discover("one", "machine")
  native.discover("two", "machine")
  await Promise.all([session.register("one", "PCM03SMAX"), session.register("two", "PCM03SMAX")])
  expect(native.links.size).toBe(1)
  expect(
    (await session.getState()).devices.filter((device) => device.state === "ready"),
  ).toHaveLength(1)
  await session.dispose()
})

test("an old failed attempt cannot overwrite a retry while native cleanup finishes", async () => {
  const { native, session } = setup()
  let releaseClose!: () => void
  const closing = new Promise<void>((resolve) => {
    releaseClose = resolve
  })
  let firstWrite!: () => void
  const writing = new Promise<void>((resolve) => {
    firstWrite = resolve
  })
  const originalWrite = native.write.bind(native)
  const originalClose = native.close.bind(native)
  const originalOpen = native.open.bind(native)
  let first = true
  native.write = async (id, token, data) => {
    if (first) {
      first = false
      firstWrite()
      await new Promise<void>(() => {})
      return
    }
    await originalWrite(id, token, data)
  }
  native.close = async (id, token) => {
    await closing
    await originalClose(id, token)
  }
  let secondOpen!: () => void
  const opened = new Promise<void>((resolve) => {
    secondOpen = resolve
  })
  let releaseOpen!: () => void
  const opening = new Promise<void>((resolve) => {
    releaseOpen = resolve
  })
  let opens = 0
  native.open = async (id, bond, token, probe, gatt, options) => {
    if (++opens === 2) {
      secondOpen()
      await opening
    }
    await originalOpen(id, bond, token, probe, gatt, options)
  }
  native.discover("machine", "machine")
  const failed = session.register("machine", "PCM03SMAX")
  await writing
  native.emit({
    type: "error",
    id: "machine",
    token: native.links.get("machine")!,
    code: "gattUnavailable",
  })
  const retried = session.register("machine", "PCM03SMAX")
  releaseClose()
  await opened
  await failed
  expect((await session.getState()).devices[0].state).toBe("connecting")
  expect((await session.getState()).error).toBeUndefined()
  releaseOpen()
  await retried
  expect((await session.getState()).devices[0].state).toBe("ready")
  await session.dispose()
})

test("TES08 registers without bonding, selects an upper sensor, and controls its own timer", async () => {
  const { native, session } = setup()
  native.read = jest.fn(async (_id, _token, _service, characteristic) =>
    Array.from(characteristic.includes("2a24") ? "TES08" : "TIMEMORE", (c) => c.charCodeAt(0)),
  )
  native.emit({
    type: "discovery",
    id: "legacy",
    name: "Black Mirror",
    rssi: -40,
    services: ["181d"],
  })
  expect((await session.getState()).candidates[0].models).toEqual(["OLD_DOUBLE"])
  await session.register("legacy", "OLD_DOUBLE")
  expect((await session.getState()).devices[0]).toMatchObject({ registered: true, state: "ready" })
  expect(native.pairingProbes).toEqual([])
  await session.selectSensor("legacy", "up")
  await session.scaleAction("legacy", "tare")
  await session.scaleAction("legacy", "startTimer")
  expect(native.written.slice(-2)).toEqual([[0], [8]])
  await session.dispose()
})

test("selecting saved equipment disconnects its category, preserves the scale, and unregisters durably", async () => {
  const { native, store, session } = setup()
  native.discover("one", "machine")
  await session.register("one", "PCM03SMAX")
  native.discover("scale", "scale")
  await session.register("scale", "BASIC3")
  native.discover("two", "machine")
  await session.selectDevice("two", "PCM03SMAX")
  expect([...native.links.keys()].sort()).toEqual(["scale", "two"])
  expect((await session.getState()).devices.filter((d) => d.registered)).toHaveLength(3)
  await session.selectDevice("one")
  expect([...native.links.keys()].sort()).toEqual(["one", "scale"])
  await session.unregister("two")
  expect((await session.getState()).devices.map((d) => d.id)).toEqual(["scale", "one"])
  expect(store.save.mock.calls.at(-1)?.[0].map((d) => d.id)).toEqual(["scale", "one"])
  await session.dispose()
})

test("temperature writes use device bounds, read back the target, and keep presets across sessions", async () => {
  const { native, store, session } = setup()
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  await session.setTemperature("machine", 70, "celsius")
  expect((await session.getState()).devices[0].temperatureSettings?.presetWire).toBe(158)
  const count = native.written.length
  await expect(session.setTemperature("machine", 100, "celsius")).rejects.toThrow()
  expect(native.written).toHaveLength(count)
  await session.savePreset("machine", "Morning", 70, "celsius")
  await session.setTemperatureUnit("machine", "fahrenheit")
  const restored = new EquipmentSession(native, store)
  expect((await restored.getState()).devices[0]).toMatchObject({
    temperatureUnit: "fahrenheit",
    presets: [{ name: "Morning", wire: 158 }],
  })
  await session.removePreset("machine", "Morning")
  expect((await session.getState()).devices[0].presets).toEqual([])
  await restored.dispose()
  await session.dispose()
})

test("temperature writes round Celsius bounds like the original app and allow 96 C", async () => {
  const { native, store, session } = setup()
  native.discover("machine", "machine")
  native.temperatureMax = 204
  await session.register("machine", "PCM03SMAX")
  await session.setTemperature("machine", 96, "celsius")
  expect((await session.getState()).devices[0].temperatureSettings?.presetWire).toBe(205)
  const writes = () => native.written.filter((bytes) => bytes[0] === 127 && bytes[4] === 0x16)
  expect(writes().at(-1)?.[5]).toBe(205)
  await expect(session.setTemperature("machine", 97, "celsius")).rejects.toThrow()
  await session.savePreset("machine", "Maximum", 96, "celsius")
  expect((await session.getState()).devices[0].presets).toEqual([{ name: "Maximum", wire: 205 }])
  await expect(session.savePreset("machine", "Too hot", 97, "celsius")).rejects.toThrow()
  await session.setTemperatureUnit("machine", "fahrenheit")
  await expect(session.setTemperature("machine", 205, "fahrenheit")).rejects.toThrow()
  expect(store.save).toHaveBeenCalled()
  await session.dispose()
})

test("machine start and stop require reported state and block equipment changes until stop is confirmed", async () => {
  const { native, session } = setup()
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  await session.startOperation("machine", "onlyExtraction")
  expect((await session.getState()).devices[0]).toMatchObject({
    machineState: 3,
    operation: "running",
  })
  await expect(session.unregister("machine")).rejects.toMatchObject({ code: "operationActive" })
  native.discover("other", "machine")
  await expect(session.selectDevice("other", "PCM03SMAX")).rejects.toMatchObject({
    code: "operationActive",
  })
  native.ignoreWork = true
  await expect(session.stopOperation("machine")).rejects.toMatchObject({ code: "stopUnconfirmed" })
  expect((await session.getState()).devices[0].operation).toBe("checkDevice")
  await expect(session.unregister("machine")).rejects.toMatchObject({ code: "operationActive" })
  native.ignoreWork = false
  await session.stopOperation("machine")
  expect((await session.getState()).devices[0]).toMatchObject({
    machineState: 0,
    operation: "idle",
  })
  await session.unregister("machine")
  expect((await session.getState()).devices).toEqual([])
  await session.dispose()
})

test("PCM extraction settings follow response ranges and expose extended settings only when reported", async () => {
  const { native, session } = setup()
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  expect((await session.getState()).devices[0].workParameters?.extraction).toBeUndefined()
  await session.setWorkParameters("machine", { pressure: 2, soaking: 4, standstill: 5 })
  expect((await session.getState()).devices[0].workParameters?.soaking.value).toBe(4)
  const writes = native.written.length
  await expect(
    session.setWorkParameters("machine", { pressure: 3, soaking: 4, standstill: 5 }),
  ).rejects.toThrow()
  expect(native.written).toHaveLength(writes)
  native.workParameters = [3, 2, 0, 10, 3, 0, 10, 30, 10, 90, 1, 9]
  await session.refreshSettings("machine")
  await session.setWorkParameters("machine", {
    pressure: 5,
    soaking: 2,
    standstill: 3,
    extraction: 50,
  })
  expect((await session.getState()).devices[0].workParameters?.extraction?.value).toBe(50)
  await expect(
    session.setWorkParameters("machine", {
      pressure: 5,
      soaking: 2,
      standstill: 3,
      extraction: 55,
    }),
  ).rejects.toThrow()
  await session.dispose()
})

test("appointment writes synchronize local device time and require matching readback", async () => {
  const { native, session } = setup()
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  const appointment = {
    mode: 2,
    hour: 7,
    minute: 15,
    tip: "alarm" as const,
    beepIndex: 3,
    enabled: true,
  }
  await session.setAppointment("machine", appointment)
  expect((await session.getState()).devices[0].appointment).toEqual(appointment)
  expect(native.written.slice(-3).map((bytes) => bytes[4])).toEqual([4, 0x23, 0x24])
  const before = native.written.length
  await expect(session.setAppointment("machine", { ...appointment, hour: 24 })).rejects.toThrow()
  expect(native.written).toHaveLength(before)
  await session.syncClock("machine", new Date(2026, 10, 12, 13, 14, 15))
  expect(native.written.at(-1)?.slice(5)).toEqual([4, 11, 12, 6, 13, 14, 15])
  expect((await session.getState()).devices[0].clockSyncedAt).toBeTruthy()
  await session.setAppointment("machine", {
    ...appointment,
    enabled: false,
    tip: "silent",
    beepIndex: 0,
  })
  expect((await session.getState()).devices[0].appointment?.enabled).toBe(false)
  await session.dispose()
})

test("a disconnected running machine keeps its safety lock after app restart until fresh state is read", async () => {
  const { native, store, session } = setup()
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  await session.startOperation("machine", "hotWater")
  native.emit({ type: "disconnected", id: "machine", token: native.links.get("machine")! })
  expect((await session.getState()).devices[0].operation).toBe("checkDevice")
  const restored = new EquipmentSession(native, store)
  await expect(restored.unregister("machine")).rejects.toMatchObject({ code: "operationActive" })
  await session.dispose()
  native.machineState = 0
  await restored.selectDevice("machine")
  expect((await restored.getState()).devices[0].operation).toBe("idle")
  await restored.unregister("machine")
  await restored.dispose()
})

test("TES08 shows upper-sensor grams and an explicitly app-derived timer that can pause and reset", async () => {
  const { native, session } = setup()
  native.read = async (_id, _token, _service, characteristic) =>
    Array.from(characteristic.includes("2a24") ? "TES08" : "TIMEMORE", (c) => c.charCodeAt(0))
  native.emit({
    type: "discovery",
    id: "legacy",
    name: "Black Mirror",
    rssi: -40,
    services: ["181d"],
  })
  await session.register("legacy", "OLD_DOUBLE")
  native.data("legacy", [16, 232, 3, 0, 0, 88, 2, 0, 0])
  expect((await session.getState()).devices[0].weightGrams).toBeNull()
  await session.selectSensor("legacy", "up")
  native.data("legacy", [16, 232, 3, 0, 0, 88, 2, 0, 0])
  expect((await session.getState()).devices[0].weightGrams).toBe(40)
  let now = 1000
  const originalNow = performance.now
  performance.now = () => now
  try {
    await session.scaleAction("legacy", "startTimer")
    now = 4500
    await session.scaleAction("legacy", "pauseTimer")
    expect((await session.getState()).devices[0]).toMatchObject({
      timerSeconds: 3.5,
      timerSource: "app",
    })
    await session.scaleAction("legacy", "resetTimer")
    expect((await session.getState()).devices[0].timerSeconds).toBe(0)
  } finally {
    performance.now = originalNow
    await session.dispose()
  }
})

test("selecting another saved machine after restart persists exactly one selected record", async () => {
  const native = new NativePeer()
  let saved: SavedDevice[] = [
    { id: "one", name: "One", model: "PCM03SMAX", category: "machine", selected: true },
    { id: "two", name: "Two", model: "PCM03SMAX", category: "machine", selected: false },
  ]
  const session = new EquipmentSession(native, {
    load: () => saved,
    save: (records) => {
      saved = records
    },
  })
  await session.selectDevice("two")
  expect(saved.filter((device) => device.selected).map((device) => device.id)).toEqual(["two"])
  await session.dispose()
})

test("a sensor preference save failure cannot change the live weight source", async () => {
  const { native, store, session } = setup()
  native.read = async (_id, _token, _service, characteristic) =>
    Array.from(characteristic.includes("2a24") ? "TES08" : "TIMEMORE", (c) => c.charCodeAt(0))
  native.emit({
    type: "discovery",
    id: "legacy",
    name: "Black Mirror",
    rssi: -40,
    services: ["181d"],
  })
  await session.register("legacy", "OLD_DOUBLE")
  await session.selectSensor("legacy", "down")
  store.save.mockImplementation(() => {
    throw new Error("disk full")
  })
  await expect(session.selectSensor("legacy", "up")).rejects.toMatchObject({
    code: "storageFailed",
  })
  native.data("legacy", [16, 232, 3, 0, 0, 88, 2, 0, 0])
  expect((await session.getState()).devices[0]).toMatchObject({ sensor: "down", weightGrams: 60 })
  await session.dispose()
})

test("machine registration detects its response model without a UI model choice", async () => {
  const { native, session } = setup()
  native.reportedMachine = "PCM03SMAXP"
  native.discover("machine", "machine")
  await session.selectDevice("machine")
  expect((await session.getState()).devices[0]).toMatchObject({
    model: "PCM03SMAXP",
    registered: true,
    state: "ready",
  })
  await session.dispose()
})

test("scale registration trusts the queried model over an advertisement model hint", async () => {
  const { native, session } = setup()
  native.reportedScale = "TES017"
  native.discover("scale", "scale")
  await session.selectDevice("scale")
  expect((await session.getState()).devices[0]).toMatchObject({
    model: "DOT",
    registered: true,
    state: "ready",
  })
  await session.dispose()
})

test("automatic scale detection never saves an unrecognized model response", async () => {
  const { native, store, session } = setup()
  native.reportedScale = "TES999"
  native.discover("scale", "scale")
  await session.selectDevice("scale")
  expect(store.save).not.toHaveBeenCalled()
  expect((await session.getState()).error).toBe("modelMismatch")
  await session.dispose()
})

test("PCM registration synchronizes the clock before asking firmware for live status", async () => {
  const { native, session } = setup()
  native.requiresClock = true
  native.discover("machine", "machine")
  await session.selectDevice("machine")
  expect((await session.getState()).devices[0]).toMatchObject({
    registered: true,
    state: "ready",
    model: "PCM03SMAX",
  })
  const commands = native.written.map((bytes) => bytes[4])
  expect(commands.indexOf(4)).toBeLessThan(commands.indexOf(0))
  await session.dispose()
}, 8000)

test("resume connects only the last selected machine and scale without replaying operation settings", async () => {
  const native = new NativePeer()
  native.reportedMachine = "PCM03SMAX"
  const records: SavedDevice[] = [
    { id: "old", name: "Old", model: "PCM03", category: "machine", selected: false },
    { id: "machine", name: "Machine", model: "PCM03SMAX", category: "machine", selected: true },
    { id: "scale", name: "Scale", model: "BASIC3", category: "scale", selected: true },
  ]
  const session = new EquipmentSession(native, { load: () => records, save: () => {} })
  await Promise.all([session.resume(), session.resume()])
  expect([...native.links.keys()].sort()).toEqual(["machine", "scale"])
  expect((await session.getState()).devices.filter((d) => d.state === "ready")).toHaveLength(2)
  const commands = native.written.filter((bytes) => bytes[0] === 127).map((bytes) => bytes[4])
  for (const mutation of [2, 0x16, 0x18, 0x23]) expect(commands).not.toContain(mutation)
  await session.dispose()
})

test("a selected running machine reconnects after link loss without replaying start", async () => {
  const { native, session } = setup()
  native.discover("machine", "machine")
  await session.selectDevice("machine")
  await session.startOperation("machine", "onlyExtraction")
  let subscription: { remove(): void }
  const recovered = new Promise<void>((resolve, reject) => {
    const deadline = setTimeout(() => {
      subscription.remove()
      reject(new Error("Reconnect did not complete"))
    }, 5000)
    subscription = session.addListener("onState", (state) => {
      if (state.devices[0]?.state === "ready" && state.devices[0]?.operation === "running") {
        clearTimeout(deadline)
        subscription.remove()
        resolve()
      }
    })
  })
  native.emit({ type: "disconnected", id: "machine", token: native.links.get("machine")! })
  await recovered
  expect(native.written.filter((bytes) => bytes[0] === 127 && bytes[4] === 2)).toHaveLength(1)
  await session.dispose()
}, 8000)

test("simultaneous link loss limits each unavailable device to its own three retries", async () => {
  const { native, session } = setup()
  native.discover("machine", "machine")
  await session.selectDevice("machine")
  native.discover("scale", "scale")
  await session.selectDevice("scale")
  const attempts: Record<string, number> = {}
  native.open = async (id) => {
    attempts[id] = (attempts[id] ?? 0) + 1
    throw Object.assign(new Error("Unavailable"), { code: "connectionFailed" })
  }
  jest.useFakeTimers({ doNotFake: ["performance"] })
  try {
    for (const id of ["machine", "scale"])
      native.emit({ type: "disconnected", id, token: native.links.get(id)! })
    await jest.advanceTimersByTimeAsync(60000)
    expect(attempts).toEqual({ machine: 3, scale: 3 })
  } finally {
    await session.dispose()
    jest.useRealTimers()
  }
})

test("a reconnect delayed by scanning is retained until the scan ends", async () => {
  const { native, session } = setup()
  native.discover("machine", "machine")
  await session.selectDevice("machine")
  let scanning = false
  native.getState = async () => ({ scanning, bluetoothState: "poweredOn" })
  native.scan = async () => {
    scanning = true
    native.emit({ type: "adapter", scanning, bluetoothState: "poweredOn" })
  }
  native.stopScan = async () => {
    scanning = false
    native.emit({ type: "adapter", scanning, bluetoothState: "poweredOn" })
  }
  await session.scan()
  jest.useFakeTimers({ doNotFake: ["performance"] })
  try {
    native.emit({ type: "disconnected", id: "machine", token: native.links.get("machine")! })
    await jest.advanceTimersByTimeAsync(2500)
    expect((await session.getState()).devices[0].state).toBe("disconnected")
    await session.stopScan()
    await jest.advanceTimersByTimeAsync(5000)
    expect((await session.getState()).devices[0].state).toBe("ready")
  } finally {
    await session.dispose()
    jest.useRealTimers()
  }
})

test("timer mode starts on a weight rise and requires a new rise after reset", async () => {
  const { native, store, session } = setup()
  const wait = (ms = 250) => new Promise((resolve) => setTimeout(resolve, ms))
  const measurement = (weightRaw: number, seconds = 0) => [
    (weightRaw >>> 24) & 255,
    (weightRaw >>> 16) & 255,
    (weightRaw >>> 8) & 255,
    weightRaw & 255,
    0,
    0,
    (seconds >>> 8) & 255,
    seconds & 255,
    0,
  ]
  const state = async () => (await session.getState()).devices[0]
  const starts = () =>
    native.written.filter(
      (bytes) => bytes[0] === 0xa5 && bytes[3] === 2 && bytes[5] === 1 && bytes[6] === 1,
    ).length
  native.reportedScale = "TES017"
  native.discover("scale", "scale")
  await session.register("scale", "DOT")
  await session.setScaleTimerMode("scale", true)
  expect(store.save).toHaveBeenLastCalledWith([
    expect.objectContaining({ id: "scale", timerMode: true }),
  ])
  native.report("scale", 1, measurement(0))
  await wait()
  expect(await state()).toMatchObject({ weightGrams: 0, timerRunning: false })
  native.report("scale", 1, measurement(100))
  await wait()
  expect(await state()).toMatchObject({ timerRunning: true, timerPaused: false })
  const started = starts()
  expect(started).toBeGreaterThan(0)
  native.report("scale", 1, measurement(100, 3))
  expect(await state()).toMatchObject({ timerSeconds: 3, timerSource: "device" })
  await session.scaleAction("scale", "pauseTimer")
  expect(await state()).toMatchObject({ timerRunning: false, timerPaused: true })
  await session.scaleAction("scale", "resetTimer")
  expect(await state()).toMatchObject({
    timerRunning: false,
    timerPaused: false,
    timerSeconds: 0,
  })
  native.report("scale", 1, measurement(100))
  await wait()
  expect(starts()).toBe(started)
  native.report("scale", 1, measurement(0))
  await wait()
  native.report("scale", 1, measurement(100))
  await wait()
  expect(starts()).toBe(started + 1)
  await session.dispose()
})
