import { encodeFrame, temperatureToWire } from "@espr/happygo-ble"

import {
  EquipmentSession,
  type EquipmentSessionOptions,
  type SavedDevice,
} from "./EquipmentSession"
import type { SessionSnapshot } from "./types"
import { NativePeer } from "../../../test/nativePeer"
import { exampleExtraction } from "../extraction/exampleExtraction"
import { ExtractionStorage } from "../extraction/ExtractionStorage"

// Real driver pacing makes multi-device integration scenarios exceed Jest's 5 s default.
jest.setTimeout(15000)

function setup(options: EquipmentSessionOptions = {}) {
  const native = new NativePeer()
  let saved: SavedDevice[] = []
  const store = {
    load: () => saved,
    save: jest.fn((records: SavedDevice[]) => {
      saved = records
    }),
  }
  const values = new Map<string, string>()
  const extractionStore = new ExtractionStorage({
    getString: (key) => values.get(key),
    delete: (key) => {
      values.delete(key)
    },
    set: (key, value) => {
      values.set(key, value)
    },
  })
  const session = new EquipmentSession(native, store, extractionStore, {
    driverOptions: { minWriteGapMs: 20, initializePauseMs: 0 },
    ...options,
  })
  return { native, store, session, extractionStore, values }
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
  expect(store.save).toHaveBeenCalled()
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

test("a saved device attempts five connections in total, keeping the UI unchanged until final failure", async () => {
  const native = new NativePeer()
  let opens = 0
  native.open = async () => {
    opens += 1
    throw Object.assign(new Error("connectionFailed"), { code: "connectionFailed" })
  }
  const saved: SavedDevice[] = [
    { id: "machine", name: "Machine", model: "PCM03SMAX", category: "machine", selected: true },
  ]
  const session = new EquipmentSession(native, {
    load: () => saved,
    save: () => {},
  })
  const snapshots: SessionSnapshot[] = []
  session.addListener((state) => snapshots.push(state))
  jest.useFakeTimers({ doNotFake: ["performance"] })
  try {
    const resuming = session.resume()
    await jest.advanceTimersByTimeAsync(20000)
    await resuming
    expect(opens).toBe(5)
    const final = await session.getState()
    expect(final.devices[0]).toMatchObject({
      registered: true,
      state: "failed",
      error: "connectionFailed",
    })
    expect(final.error).toBe("connectionFailed")
    // Only the final failure publishes an error or leaves the connecting state.
    expect(
      snapshots
        .slice(0, -2)
        .every(
          (snapshot) =>
            snapshot.devices[0]?.state === "connecting" &&
            snapshot.devices[0]?.error === undefined &&
            snapshot.error === undefined,
        ),
    ).toBe(true)
    expect(snapshots.filter((snapshot) => snapshot.error === "connectionFailed")).toHaveLength(1)
  } finally {
    await session.dispose()
    jest.useRealTimers()
  }
})

test("a saved device silently succeeds on the third auto-reconnect attempt", async () => {
  const native = new NativePeer()
  const originalOpen = native.open.bind(native)
  let opens = 0
  native.open = async (id, bond, token, probe, gatt, options) => {
    opens += 1
    if (opens <= 2) throw Object.assign(new Error("connectionFailed"), { code: "connectionFailed" })
    return originalOpen(id, bond, token, probe, gatt, options)
  }
  const saved: SavedDevice[] = [
    { id: "machine", name: "Machine", model: "PCM03SMAX", category: "machine", selected: true },
  ]
  const session = new EquipmentSession(native, {
    load: () => saved,
    save: () => {},
  })
  const snapshots: SessionSnapshot[] = []
  session.addListener((state) => snapshots.push(state))
  jest.useFakeTimers({ doNotFake: ["performance"] })
  try {
    const resuming = session.resume()
    await jest.advanceTimersByTimeAsync(20000)
    await resuming
    expect(opens).toBe(3)
    expect((await session.getState()).devices[0]).toMatchObject({
      registered: true,
      state: "ready",
      error: undefined,
    })
    expect(snapshots.every((snapshot) => snapshot.error === undefined)).toBe(true)
  } finally {
    await session.dispose()
    jest.useRealTimers()
  }
})

test("link-loss reconnection keeps the visible state unchanged until its third attempt fails", async () => {
  const { native, session } = setup()
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  const snapshots: SessionSnapshot[] = []
  session.addListener((state) => snapshots.push(state))
  native.open = async () => {
    throw Object.assign(new Error("connectionFailed"), { code: "connectionFailed" })
  }
  jest.useFakeTimers({ doNotFake: ["performance"] })
  try {
    native.emit({ type: "disconnected", id: "machine", token: native.links.get("machine")! })
    await jest.advanceTimersByTimeAsync(20000)
    expect(snapshots.filter((snapshot) => snapshot.error === "connectionFailed")).toHaveLength(1)
    expect(
      snapshots
        .slice(0, -2)
        .every(
          (snapshot) =>
            snapshot.devices[0]?.state === "disconnected" &&
            snapshot.devices[0]?.error === undefined &&
            snapshot.error === undefined,
        ),
    ).toBe(true)
    expect((await session.getState()).devices[0]).toMatchObject({
      state: "failed",
      error: "connectionFailed",
    })
  } finally {
    await session.dispose()
    jest.useRealTimers()
  }
})

test("a failed telemetry read schedules a reconnect instead of staying disconnected", async () => {
  const { native, session } = setup()
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  const originalWrite = native.write.bind(native)
  let failures = 1
  native.write = async (id, token, bytes) => {
    if (failures > 0 && bytes[0] === 127 && bytes[4] === 0) {
      failures -= 1
      throw Object.assign(new Error("connectionFailed"), { code: "connectionFailed" })
    }
    return originalWrite(id, token, bytes)
  }
  await expect(session.refreshBattery("machine")).rejects.toBeTruthy()
  expect((await session.getState()).devices[0].state).toBe("disconnected")
  const deadline = Date.now() + 10000
  let state = (await session.getState()).devices[0].state
  while (state !== "ready" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    state = (await session.getState()).devices[0].state
  }
  expect(state).toBe("ready")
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
  await expect(session.register("scale", "BASIC3")).rejects.toMatchObject({
    code: "pairingFailed",
  })
  expect(store.save).not.toHaveBeenCalled()
  expect(native.written).toEqual([])
  expect((await session.getState()).devices[0]).toMatchObject({
    state: "failed",
    error: "pairingFailed",
  })
  await session.dispose()
})

test("unconfirmed machine identity cannot be persisted", async () => {
  const { native, store, session } = setup()
  native.wrongModel = true
  native.discover("machine", "machine")
  await expect(session.register("machine", "PCM03SMAX")).rejects.toMatchObject({
    code: "modelMismatch",
  })
  expect(store.save).not.toHaveBeenCalled()
  expect((await session.getState()).devices[0]).toMatchObject({
    state: "failed",
    error: "modelMismatch",
  })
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
  await expect(session.register("machine", "PCM03SMAX")).rejects.toMatchObject({
    code: "storageFailed",
  })
  expect((await session.getState()).devices[0]).toMatchObject({
    registered: false,
    state: "failed",
    error: "storageFailed",
  })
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
  const results = await Promise.allSettled([
    session.register("one", "PCM03SMAX"),
    session.register("two", "PCM03SMAX"),
  ])
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1)
  expect(results.find((result) => result.status === "rejected")).toMatchObject({
    reason: { code: "categoryBusy" },
  })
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
  await session.removePreset("machine", (await session.getState()).devices[0].presets![0].id)
  expect((await session.getState()).devices[0].presets).toEqual([])
  await restored.dispose()
  await session.dispose()
})

test("machine presets save every supported setting locally and apply the snapshot with readback", async () => {
  const { native, store, session } = setup()
  native.workParameters = [3, 2, 0, 10, 3, 0, 10, 30, 10, 90, 1, 9]
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  await session.setTemperature("machine", 70, "celsius")
  await session.setWorkParameters("machine", {
    pressure: 5,
    soaking: 4,
    standstill: 6,
    extraction: 50,
  })
  const writes = native.written.length
  await session.savePreset("machine", "Morning", 70, "celsius")
  expect(native.written).toHaveLength(writes)
  const preset = {
    id: expect.any(String),
    createdAt: expect.any(String),
    name: "Morning",
    wire: 158,
    unit: "celsius",
    parameters: { pressure: 5, soaking: 4, standstill: 6, extraction: 50 },
  }
  expect((await session.getState()).devices[0].presets).toEqual([preset])
  const restored = new EquipmentSession(native, store)
  expect((await restored.getState()).devices[0].presets).toEqual([preset])
  await session.setTemperature("machine", 80, "celsius")
  await session.setWorkParameters("machine", {
    pressure: 2,
    soaking: 1,
    standstill: 2,
    extraction: 30,
  })
  await session.setTemperatureUnit("machine", "fahrenheit")
  await session.applyPreset("machine", (await session.getState()).devices[0].presets![0].id)
  expect((await session.getState()).devices[0]).toMatchObject({
    temperatureUnit: "celsius",
    temperatureSettings: { presetWire: 158 },
    workParameters: {
      pressure: { value: 5 },
      soaking: { value: 4 },
      standstill: { value: 6 },
      extraction: { value: 50 },
    },
    presets: [preset],
  })
  await restored.dispose()
  await session.dispose()
})

test("duplicate preset names retain independent IDs and snapshots in newest-first order", async () => {
  const { native, store, session } = setup()
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  await session.savePreset("machine", "Morning", 70, "celsius")
  const older = (await session.getState()).devices[0].presets![0]
  await session.savePreset("machine", "Morning", 80, "celsius")
  const [newer, previous] = (await session.getState()).devices[0].presets!
  expect(newer.id).not.toBe(older.id)
  expect(previous).toEqual(older)
  expect(newer.name).toBe(older.name)
  expect(Date.parse(newer.createdAt)).toBeGreaterThanOrEqual(Date.parse(older.createdAt))
  await session.applyPreset("machine", older.id)
  expect((await session.getState()).devices[0].temperatureSettings?.presetWire).toBe(158)
  await session.applyPreset("machine", newer.id)
  expect((await session.getState()).devices[0].temperatureSettings?.presetWire).toBe(176)
  const restored = new EquipmentSession(native, store)
  expect((await restored.getState()).devices[0].presets).toEqual([newer, older])
  await session.removePreset("machine", older.id)
  expect((await session.getState()).devices[0].presets).toEqual([newer])
  await restored.dispose()
  await session.dispose()
})

test("legacy full presets receive persistent IDs and retain reverse save order after restart", async () => {
  const { native, store, session } = setup()
  store.save(
    JSON.parse(
      JSON.stringify([
        {
          id: "machine",
          name: "Machine",
          model: "PCM03SMAX",
          category: "machine",
          presets: [70, 80].map((wire) => ({
            name: "Morning",
            wire,
            unit: "celsius",
            parameters: { pressure: 1, soaking: 2, standstill: 3 },
          })),
        },
      ]),
    ),
  )
  const migrated = new EquipmentSession(native, store)
  const presets = (await migrated.getState()).devices[0].presets!
  expect(presets.map((preset) => preset.wire)).toEqual([80, 70])
  expect(new Set(presets.map((preset) => preset.id)).size).toBe(2)
  expect(presets.every((preset) => Number.isFinite(Date.parse(preset.createdAt)))).toBe(true)
  const restarted = new EquipmentSession(native, store)
  expect((await restarted.getState()).devices[0].presets).toEqual(presets)
  await migrated.dispose()
  await restarted.dispose()
  await session.dispose()
})

test("preset application checks every setting before writing any value to the machine", async () => {
  const { native, session } = setup()
  native.workParameters = [3, 2, 0, 10, 3, 0, 10, 30, 10, 90, 1, 9]
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  await session.savePreset("machine", "Morning", 70, "celsius")
  native.workParameters[11] = 2
  native.workParameters[0] = 2
  await session.refreshSettings("machine")
  const writes = native.written.length
  await expect(
    session.applyPreset("machine", (await session.getState()).devices[0].presets![0].id),
  ).rejects.toMatchObject({
    code: "invalidSetting",
  })
  expect(native.written).toHaveLength(writes)
  await session.dispose()
})

test("preset application does not write extraction settings if the machine starts during temperature readback", async () => {
  const { native, session } = setup()
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  await session.savePreset("machine", "Morning", 160, "fahrenheit")
  const originalWrite = native.write.bind(native)
  native.write = async (id, token, bytes) => {
    await originalWrite(id, token, bytes)
    if (bytes[0] === 127 && bytes[4] === 0x16)
      native.data(id, [...encodeFrame(0, [0, 50, 0, 60, 3, 0], 126)])
  }
  await expect(
    session.applyPreset("machine", (await session.getState()).devices[0].presets![0].id),
  ).rejects.toMatchObject({
    code: "operationActive",
  })
  expect(native.written.filter((bytes) => bytes[0] === 127 && bytes[4] === 0x18)).toHaveLength(0)
  expect((await session.getState()).devices[0].temperatureUnit).not.toBe("fahrenheit")
  await session.dispose()
})

test("old temperature-only presets are discarded when registered devices load", async () => {
  const { native, store, session } = setup()
  store.save(
    JSON.parse(
      '[{"id":"machine","name":"Machine","model":"PCM03SMAX","category":"machine","presets":[{"name":"Old","wire":195}]}]',
    ),
  )
  const restored = new EquipmentSession(native, store)
  expect((await restored.getState()).devices[0].presets).toEqual([])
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
  expect((await session.getState()).devices[0].presets).toEqual([
    {
      id: expect.any(String),
      createdAt: expect.any(String),
      name: "Maximum",
      wire: 205,
      unit: "celsius",
      parameters: { pressure: 1, soaking: 2, standstill: 3 },
    },
  ])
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

test("a lost stop receipt still succeeds when the machine reports stopped", async () => {
  const { native, session } = setup()
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  await session.startOperation("machine", "onlyExtraction")
  native.dropWorkReceipt = true
  await session.stopOperation("machine")
  expect(native.written.filter((bytes) => bytes[0] === 127 && bytes[4] === 2)).toHaveLength(4)
  expect((await session.getState()).devices[0]).toMatchObject({
    machineState: 0,
    operation: "idle",
  })
  await session.dispose()
})

test("preheat backs up the target and extraction settings, then restores both after completion", async () => {
  const { native, store, session } = setup()
  native.workParameters = [5, 2, 0, 10, 3, 0, 10, 50, 10, 240, 1, 9]
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  expect((await session.getState()).devices[0].temperatureSettings?.presetWire).toBe(140)
  await session.startPreheat("machine", 80, "celsius", true)
  expect((await session.getState()).devices[0]).toMatchObject({
    operation: "running",
    operationMode: "hotExtraction",
    preheating: true,
    preheatFailed: false,
    preheatTemperature: { value: 80, unit: "celsius" },
    preheatExtraction: true,
    temperatureSettings: { presetWire: 176 },
    workParameters: {
      pressure: { value: 8 },
      soaking: { value: 0 },
      standstill: { value: 0 },
      extraction: { value: 200 },
    },
  })
  expect(native.machineState).toBe(1)
  await expect(session.startOperation("machine", "hotWater")).rejects.toMatchObject({
    code: "operationActive",
  })
  await expect(session.setTemperature("machine", 90, "celsius")).rejects.toMatchObject({
    code: "operationActive",
  })
  native.machineState = 2
  await session.refreshBattery("machine")
  const deadline = Date.now() + 5000
  let device = (await session.getState()).devices[0]
  while (device.temperatureSettings?.presetWire !== 140 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    device = (await session.getState()).devices[0]
  }
  expect(device).toMatchObject({
    operation: "idle",
    preheating: false,
    preheatFailed: false,
    temperatureSettings: { presetWire: 140 },
    workParameters: {
      pressure: { value: 5 },
      soaking: { value: 2 },
      standstill: { value: 3 },
      extraction: { value: 50 },
    },
  })
  expect(store.load()[0].preheatTemperature).toEqual({ value: 80, unit: "celsius" })
  expect(store.load()[0].preheatExtraction).toBe(true)
  await session.dispose()
})

test("preheat without extraction uses the heating-only mode and remembers the choice", async () => {
  const { native, store, session } = setup()
  native.workParameters = [5, 2, 0, 10, 3, 0, 10, 50, 10, 240, 1, 9]
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  await session.startPreheat("machine", 80, "celsius", false)
  expect((await session.getState()).devices[0]).toMatchObject({
    operation: "running",
    operationMode: "hotWater",
    preheating: true,
    preheatTemperature: { value: 80, unit: "celsius" },
    preheatExtraction: false,
  })
  expect(native.machineState).toBe(5)
  expect(store.load()[0].preheatExtraction).toBe(false)
  await session.dispose()
})

test("stopping a preheat restores the backed-up target and extraction settings", async () => {
  const { native, session } = setup()
  native.workParameters = [5, 2, 0, 10, 3, 0, 10, 50, 10, 240, 1, 9]
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  await session.startPreheat("machine", 85, "celsius", true)
  expect((await session.getState()).devices[0]).toMatchObject({
    temperatureSettings: { presetWire: 185 },
    workParameters: {
      pressure: { value: 8 },
      soaking: { value: 0 },
      standstill: { value: 0 },
      extraction: { value: 200 },
    },
  })
  await session.stopOperation("machine")
  const deadline = Date.now() + 5000
  let device = (await session.getState()).devices[0]
  while (device.temperatureSettings?.presetWire !== 140 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    device = (await session.getState()).devices[0]
  }
  expect(device).toMatchObject({
    operation: "idle",
    preheating: false,
    temperatureSettings: { presetWire: 140 },
    workParameters: {
      pressure: { value: 5 },
      soaking: { value: 2 },
      standstill: { value: 3 },
      extraction: { value: 50 },
    },
  })
  await session.dispose()
})

test("preheat validates the extraction profile before changing any machine setting", async () => {
  const { native, session } = setup()
  native.workParameters = [5, 2, 0, 10, 3, 0, 10, 50, 10, 180, 1, 9]
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  const writes = native.written.length
  await expect(session.startPreheat("machine", 80, "celsius", true)).rejects.toMatchObject({
    code: "invalidSetting",
  })
  expect(native.written).toHaveLength(writes)
  expect((await session.getState()).devices[0]).toMatchObject({
    temperatureSettings: { presetWire: 140 },
    workParameters: {
      pressure: { value: 5 },
      soaking: { value: 2 },
      standstill: { value: 3 },
      extraction: { value: 50 },
    },
  })
  await session.dispose()
})

test("preheat can be retried after the link drops while it is starting", async () => {
  const { native, session } = setup()
  native.workParameters = [5, 2, 0, 10, 3, 0, 10, 50, 10, 240, 1, 9]
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  const originalWrite = native.write.bind(native)
  let dropped = false
  native.write = async (id, token, bytes) => {
    if (!dropped && bytes[0] === 127 && bytes[4] === 0x18) {
      dropped = true
      native.emit({ type: "disconnected", id, token: native.links.get(id)! })
      throw Object.assign(new Error("connectionFailed"), { code: "connectionFailed" })
    }
    return originalWrite(id, token, bytes)
  }
  await expect(session.startPreheat("machine", 80, "celsius", true)).rejects.toMatchObject({
    code: "connectionFailed",
  })
  native.write = originalWrite
  // The dropped link reconnects on its own; the failed preheat's restore job
  // must then finish or fail bounded instead of rejecting every retry before
  // any command reaches the machine.
  const deadline = Date.now() + 15000
  let started = false
  while (!started && Date.now() < deadline) {
    try {
      await session.startPreheat("machine", 80, "celsius", true)
      started = true
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  expect(started).toBe(true)
  expect((await session.getState()).devices[0]).toMatchObject({
    state: "ready",
    operation: "running",
    preheating: true,
  })
  await session.dispose()
})

test("a failed preheat start clears its uncertain operation and restores settings without reconnecting", async () => {
  const { native, session } = setup()
  native.workParameters = [5, 2, 0, 10, 3, 0, 10, 50, 10, 240, 1, 9]
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  native.ignoreWork = true
  try {
    await expect(session.startPreheat("machine", 80, "celsius", true)).rejects.toMatchObject({
      code: "operationUnconfirmed",
    })
    const deadline = Date.now() + 5000
    let device = (await session.getState()).devices[0]
    while (device.temperatureSettings?.presetWire !== 140 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      device = (await session.getState()).devices[0]
    }
    expect(device).toMatchObject({
      state: "ready",
      operation: "idle",
      preheating: false,
      temperatureSettings: { presetWire: 140 },
      workParameters: {
        pressure: { value: 5 },
        soaking: { value: 2 },
        standstill: { value: 3 },
        extraction: { value: 50 },
      },
    })
    expect(native.profiles.filter((profile) => profile.id === "machine")).toHaveLength(1)
    native.ignoreWork = false
    await session.startPreheat("machine", 80, "celsius", true)
    expect((await session.getState()).devices[0]).toMatchObject({
      operation: "running",
      preheating: true,
    })
  } finally {
    await session.dispose()
  }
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
    mode: "onlyExtraction" as const,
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
  await expect(session.selectDevice("scale")).rejects.toMatchObject({ code: "modelMismatch" })
  expect(store.save).not.toHaveBeenCalled()
  expect((await session.getState()).devices[0]).toMatchObject({
    state: "failed",
    error: "modelMismatch",
  })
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
    subscription = session.addListener((state) => {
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

test.each([
  ["hotExtraction", 1, 1],
  ["hotWater", 0, 5],
  ["onlyExtraction", 2, 3],
] as const)(
  "machine %s uses the original HappyGo WorkMode and tolerates a delayed state",
  async (mode, wireMode, state) => {
    const { native, session } = setup()
    native.discover("machine", "machine")
    await session.register("machine", "PCM03SMAX")
    const write = native.write.bind(native)
    let pendingState: number | undefined
    let stale = false
    native.write = async (id, token, bytes) => {
      if (bytes[0] === 127 && bytes[4] === 2) {
        pendingState = bytes[6] ? [5, 1, 3][bytes[5]] : 0
        stale = true
        native.ignoreWork = true
      } else if (bytes[0] === 127 && bytes[4] === 0 && pendingState !== undefined) {
        if (stale) stale = false
        else native.machineState = pendingState
      }
      await write(id, token, bytes)
    }
    try {
      await expect(session.startOperation("machine", mode)).resolves.toBeUndefined()
      expect(
        native.written
          .filter((bytes) => bytes[0] === 127 && bytes[4] === 2)
          .map((bytes) => bytes.slice(5)),
      ).toEqual([[wireMode, 1]])
      expect((await session.getState()).devices[0]).toMatchObject({
        machineState: state,
        operation: "running",
        operationMode: mode,
      })
      await expect(session.stopOperation("machine")).resolves.toBeUndefined()
      expect(
        native.written
          .filter((bytes) => bytes[0] === 127 && bytes[4] === 2)
          .map((bytes) => bytes.slice(5)),
      ).toEqual([
        [wireMode, 1],
        [wireMode, 0],
      ])
      expect((await session.getState()).devices[0]).toMatchObject({
        machineState: 0,
        operation: "idle",
      })
    } finally {
      await session.dispose()
    }
  },
)

test("an acknowledged start without a state change remains uncertain and is never replayed", async () => {
  const { native, session } = setup()
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  native.ignoreWork = true
  try {
    await expect(session.startOperation("machine", "hotExtraction")).rejects.toMatchObject({
      code: "operationUnconfirmed",
    })
    expect((await session.getState()).devices[0].operation).toBe("checkDevice")
    await expect(session.unregister("machine")).rejects.toMatchObject({ code: "operationActive" })
    expect(native.written.filter((bytes) => bytes[0] === 127 && bytes[4] === 2)).toHaveLength(1)
  } finally {
    await session.dispose()
  }
})

test.each([
  [96, "celsius", 204, true],
  [92, "celsius", 197, true],
  [91, "celsius", 195, true],
  [92, "celsius", 195, false],
  [198, "fahrenheit", 197, false],
] as const)(
  "temperature %s %s verifies a reported %s F without hiding a mismatch",
  async (target, unit, reported, succeeds) => {
    const { native, session } = setup()
    native.discover("machine", "machine")
    native.temperatureMax = 204
    await session.register("machine", "PCM03SMAX")
    const write = native.write.bind(native)
    native.write = async (id, token, bytes) => {
      await write(id, token, bytes)
      if (bytes[0] === 127 && bytes[4] === 0x16) native.target = reported
    }
    try {
      const setting = session.setTemperature("machine", target, unit)
      if (succeeds) await expect(setting).resolves.toBeUndefined()
      else await expect(setting).rejects.toMatchObject({ code: "invalidData" })
      expect((await session.getState()).devices[0].temperatureSettings?.presetWire).toBe(reported)
      expect(native.written.filter((bytes) => bytes[0] === 127 && bytes[4] === 0x16)).toHaveLength(
        1,
      )
    } finally {
      await session.dispose()
    }
  },
)

test.each([true, false])(
  "a lost temperature receipt verifies actual state without disconnect (applied=%s)",
  async (applied) => {
    const { native, session } = setup()
    native.discover("machine", "machine")
    await session.register("machine", "PCM03SMAX")
    const write = native.write.bind(native)
    native.write = async (id, token, bytes) => {
      if (bytes[0] === 127 && bytes[4] === 0x16) {
        native.written.push(bytes)
        if (applied) native.target = bytes[5]
        return
      }
      await write(id, token, bytes)
    }
    try {
      const result = session.setTemperature("machine", 70, "celsius")
      if (applied) await expect(result).resolves.toBeUndefined()
      else await expect(result).rejects.toMatchObject({ name: "CommandTimeoutError" })
      expect((await session.getState()).devices[0]).toMatchObject({
        state: "ready",
        temperatureSettings: { presetWire: applied ? 158 : 140 },
      })
      expect(native.links.has("machine")).toBe(true)
      expect(native.written.filter((bytes) => bytes[0] === 127 && bytes[4] === 0x16)).toHaveLength(
        1,
      )
    } finally {
      await session.dispose()
    }
  },
)

test("a machine full-charge flag overrides its lower raw battery estimate", async () => {
  const { native, session } = setup()
  native.machineBattery = 85
  native.machineChargeFlags = 0xc0
  native.discover("machine", "machine")
  try {
    await session.register("machine", "PCM03SMAX")
    expect((await session.getState()).devices[0]).toMatchObject({
      battery: 100,
      full: true,
      charging: false,
    })
  } finally {
    await session.dispose()
  }
})

test("foreground resume refreshes the battery of already connected equipment", async () => {
  const { native, session } = setup()
  native.machineBattery = 85
  native.machineChargeFlags = 0x80
  native.scaleBattery = 75
  native.reportedScale = "TES017"
  native.discover("machine", "machine")
  native.discover("scale", "scale")
  try {
    await session.register("machine", "PCM03SMAX")
    await session.register("scale", "DOT")
    native.machineChargeFlags = 0x40
    native.scaleBattery = 100
    await session.resume()
    const devices = (await session.getState()).devices
    expect(devices.find((device) => device.id === "machine")).toMatchObject({
      battery: 100,
      full: true,
    })
    expect(devices.find((device) => device.id === "scale")).toMatchObject({ battery: 100 })
  } finally {
    await session.dispose()
  }
})

test.each([false, true])(
  "background reads keep controls enabled and recheck queued settings (running=%s)",
  async (running) => {
    const { native, session } = setup()
    native.discover("machine", "machine")
    await session.register("machine", "PCM03SMAX")
    const write = native.write.bind(native)
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const reading = new Promise<void>((resolve) => {
      entered = resolve
    })
    let hold = true
    native.write = async (id, token, bytes) => {
      if (hold && bytes[0] === 127 && bytes[4] === 0) {
        hold = false
        entered()
        await gate
      }
      await write(id, token, bytes)
    }
    const before = native.written.filter((bytes) => bytes[0] === 127 && bytes[4] === 0).length
    const refresh = session.refreshMachine("machine")
    let setting: Promise<void> | undefined
    let battery: Promise<void> | undefined
    try {
      await reading
      expect((await session.getState()).devices[0].commandPending).not.toBe(true)
      battery = session.refreshBattery("machine")
      setting = session.setTemperature("machine", 70, "celsius")
      expect(native.written.filter((bytes) => bytes[0] === 127 && bytes[4] === 0x16)).toHaveLength(
        0,
      )
      if (running) native.machineState = 3
      const verified = running
        ? expect(setting).rejects.toMatchObject({ code: "operationActive" })
        : expect(setting).resolves.toBeUndefined()
      release()
      await Promise.all([refresh, battery, verified])
      expect(native.written.filter((bytes) => bytes[0] === 127 && bytes[4] === 0)).toHaveLength(
        before + 1,
      )
      expect((await session.getState()).devices[0]).toMatchObject({
        state: "ready",
        commandPending: false,
        temperatureSettings: { presetWire: running ? 140 : 158 },
      })
    } finally {
      release()
      await Promise.allSettled([refresh, battery, setting])
      await session.dispose()
    }
  },
)

test("pull reconnect replaces only an unresponsive link without replaying controls", async () => {
  const { native, session } = setup()
  native.reportedScale = "TES017"
  native.discover("machine", "machine")
  native.discover("scale", "scale")
  try {
    await session.register("machine", "PCM03SMAX")
    await session.register("scale", "DOT")
    const oldLinks = new Map(native.links)
    const before = native.written.length
    const write = native.write.bind(native)
    let started!: () => void
    const readStarted = new Promise<void>((resolve) => {
      started = resolve
    })
    native.write = async (id, token, bytes) => {
      if (id === "machine" && token === oldLinks.get("machine") && bytes[4] === 0) {
        started()
        return
      }
      return write(id, token, bytes)
    }
    const read = session.refreshBattery("machine").catch(() => {})
    await readStarted
    // The already pending read has no response; new sessions can answer normally.
    await Promise.all([session.reconnectSaved(), session.reconnectSaved()])
    await read
    const devices = (await session.getState()).devices
    expect(devices.map((d) => d.state)).toEqual(["ready", "ready"])
    expect(native.links.get("machine")).not.toBe(oldLinks.get("machine"))
    expect(native.links.get("scale")).toBe(oldLinks.get("scale"))
    expect(native.profiles).toHaveLength(3)
    expect(
      native.written
        .slice(before)
        .filter((bytes) => bytes[0] === 127 && [2, 0x16, 0x18, 0x23].includes(bytes[4])),
    ).toHaveLength(0)
  } finally {
    await session.dispose()
  }
})

test("periodic battery refresh never opens disconnected equipment", async () => {
  const native = new NativePeer()
  const session = new EquipmentSession(native, {
    load: () => [
      { id: "machine", name: "Machine", category: "machine", model: "PCM03SMAX", selected: true },
      { id: "scale", name: "Scale", category: "scale", model: "DOT", selected: true },
    ],
    save: () => {},
  })
  try {
    await session.refreshBatteries()
    await session.refreshBatteries()
    expect(native.profiles).toHaveLength(0)
    expect(native.written).toHaveLength(0)
    expect((await session.getState()).devices.every((d) => d.state === "disconnected")).toBe(true)
  } finally {
    await session.dispose()
  }
})

test("pull reconnect queries healthy equipment without replacing either link", async () => {
  const { native, session } = setup()
  native.reportedScale = "TES017"
  native.discover("machine", "machine")
  native.discover("scale", "scale")
  try {
    await session.register("machine", "PCM03SMAX")
    await session.register("scale", "DOT")
    const links = new Map(native.links)
    const before = native.written.length
    await session.reconnectSaved()
    expect(native.links).toEqual(links)
    expect(native.profiles).toHaveLength(2)
    expect(native.written.slice(before).map((b) => (b[0] === 127 ? b[4] : b[3]))).toEqual([0, 5])
  } finally {
    await session.dispose()
  }
})

test.each(["machine", "scale"] as const)(
  "periodic queries mark an unresponsive %s disconnected without reconnecting",
  async (silent) => {
    const { native, session } = setup()
    native.reportedScale = "TES017"
    native.discover("machine", "machine")
    native.discover("scale", "scale")
    try {
      await session.register("machine", "PCM03SMAX")
      await session.register("scale", "DOT")
      const write = native.write.bind(native)
      native.write = async (id, token, bytes) => {
        if (id === silent) return
        return write(id, token, bytes)
      }
      const opens = native.profiles.length
      await session.refreshBatteries()
      const devices = (await session.getState()).devices
      expect(devices.find((d) => d.id === silent)).toMatchObject({
        state: "disconnected",
        battery: null,
        temperature: null,
      })
      expect(devices.find((d) => d.id !== silent)?.state).toBe("ready")
      expect(native.links.has(silent)).toBe(false)
      jest.useFakeTimers({ doNotFake: ["performance"] })
      await jest.advanceTimersByTimeAsync(20000)
      jest.useRealTimers()
      await session.refreshBatteries()
      expect(native.profiles).toHaveLength(opens)
    } finally {
      await session.dispose()
      jest.useRealTimers()
    }
  },
)

test("a pending scale connection does not block commands to the ready machine", async () => {
  const { native, session } = setup()
  native.discover("machine", "machine")
  native.discover("scale", "scale")
  native.reportedScale = "TES017"
  await session.selectDevice("machine", "PCM03SMAX")
  let release!: () => void
  native.bondGate = new Promise<void>((resolve) => {
    release = resolve
  })
  let entered!: () => void
  const started = new Promise<void>((resolve) => {
    entered = resolve
  })
  const open = native.open.bind(native)
  native.open = async (...args) => {
    if (args[0] === "scale") entered()
    return open(...args)
  }
  const connecting = session.selectDevice("scale", "DOT")
  try {
    await started
    await expect(session.syncClock("machine")).resolves.toBeUndefined()
    expect((await session.getState()).devices.find((d) => d.id === "machine")?.state).toBe("ready")
  } finally {
    release()
    await connecting
    await session.dispose()
  }
})

test("a pending machine connection leaves scale controls and category selection available", async () => {
  const { native, session } = setup()
  native.reportedScale = "TES017"
  native.discover("scale", "scale")
  native.discover("machine", "machine")
  await session.selectDevice("scale", "DOT")
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let entered!: () => void
  const started = new Promise<void>((resolve) => {
    entered = resolve
  })
  const open = native.open.bind(native)
  native.open = async (...args) => {
    if (args[0] === "machine") {
      entered()
      await gate
    }
    return open(...args)
  }
  const connecting = session.selectDevice("machine", "PCM03SMAX")
  try {
    await started
    await expect(session.scaleAction("scale", "tare")).resolves.toBeUndefined()
    await expect(session.selectDevice("scale")).resolves.toBeUndefined()
  } finally {
    release()
    await connecting
    await session.dispose()
  }
})

test("manual disconnect keeps registration and suppresses retries and foreground restoration until explicit connect", async () => {
  const { native, session } = setup()
  native.discover("machine", "machine")
  await session.selectDevice("machine", "PCM03SMAX")
  const opens = native.profiles.length
  const before = native.written.length
  try {
    await session.disconnectDevice("machine")
    expect((await session.getState()).devices[0]).toMatchObject({
      registered: true,
      selected: true,
      state: "disconnected",
      temperature: null,
      battery: null,
    })
    expect(native.links.has("machine")).toBe(false)
    jest.useFakeTimers({ doNotFake: ["performance"] })
    await jest.advanceTimersByTimeAsync(20000)
    jest.useRealTimers()
    await session.resume()
    await session.refreshBatteries()
    expect(native.profiles).toHaveLength(opens)
    expect(native.written).toHaveLength(before)
    await session.selectDevice("machine")
    expect((await session.getState()).devices[0].state).toBe("ready")
    expect(native.profiles).toHaveLength(opens + 1)
  } finally {
    await session.dispose()
    jest.useRealTimers()
  }
})

test.each(["machine", "scale"] as const)(
  "%s is connected after identity while remaining values load from its last display cache",
  async (category) => {
    const { native, session, store } = setup()
    native.reportedScale = "TES017"
    native.discover(category, category)
    await session.selectDevice(category, category === "machine" ? "PCM03SMAX" : "DOT")
    if (category === "scale") {
      native.report("scale", 1, [0, 0, 0, 123, 0, 0, 0, 42, 0])
      expect((await session.getState()).devices[0].weightGrams).toBeGreaterThan(0)
      expect((await session.getState()).devices[0].timerSeconds).toBeGreaterThan(0)
    }
    await session.disconnectDevice(category)
    await session.dispose()
    native.machineBattery = 74
    native.scaleBattery = 72
    native.target = 160
    const restored = new EquipmentSession(native, {
      load: () => JSON.parse(JSON.stringify(store.load())),
      save: (records) => store.save(records),
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let entered!: () => void
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    const write = native.write.bind(native)
    native.write = async (id, token, bytes) => {
      if ((category === "machine" && bytes[4] === 4) || (category === "scale" && bytes[3] === 6)) {
        entered()
        await gate
      }
      return write(id, token, bytes)
    }
    const connecting = restored.selectDevice(category)
    try {
      await started
      expect((await restored.getState()).devices[0]).toMatchObject({
        registered: true,
        state: "ready",
        initializing: true,
        battery: category === "machine" ? 50 : 90,
        ...(category === "machine"
          ? { temperature: 60, temperatureSettings: { presetWire: 140 } }
          : { weightGrams: 0, timerSeconds: 0 }),
      })
      expect(store.load()[0].lastKnown?.battery).toBe(category === "machine" ? 50 : 90)
      release()
      await connecting
      expect((await restored.getState()).devices[0]).toMatchObject({
        initializing: false,
        battery: category === "machine" ? 74 : 72,
        ...(category === "machine" ? { temperatureSettings: { presetWire: 160 } } : {}),
      })
    } finally {
      release()
      await connecting
      await restored.dispose()
    }
  },
)

test.each(["machine", "scale"] as const)(
  "a %s initial-value failure preserves the identified registration",
  async (category) => {
    const { native, session, store } = setup()
    native.reportedScale = "TES017"
    native.discover(category, category)
    const write = native.write.bind(native)
    native.write = async (id, token, bytes) => {
      if ((category === "machine" && bytes[4] === 4) || (category === "scale" && bytes[3] === 6))
        throw Object.assign(new Error("Link unavailable"), { code: "gattUnavailable" })
      return write(id, token, bytes)
    }
    try {
      await expect(
        session.selectDevice(category, category === "machine" ? "PCM03SMAX" : "DOT"),
      ).rejects.toMatchObject({ code: "gattUnavailable" })
      expect((await session.getState()).devices[0]).toMatchObject({
        registered: true,
        state: "disconnected",
        initializing: false,
      })
      expect(store.load()).toHaveLength(1)
      expect(native.profiles).toHaveLength(1)
    } finally {
      await session.dispose()
    }
  },
)

test.each(["idle", "running", "background"])(
  "automatic extraction handles an in-flight telemetry query on the first attempt (%s)",
  async (condition) => {
    const { native, session } = setup()
    native.discover("machine", "machine")
    native.discover("scale", "scale")
    await session.register("machine", "PCM03SMAX")
    await session.register("scale", "BASIC3")
    const startExtraction = jest.fn(async (_config: string) => {})
    Object.assign(native, {
      startExtraction,
      stopExtraction: async () => {},
      getExtractionSnapshot: async () => "{}",
    })
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const reading = new Promise<void>((resolve) => {
      entered = resolve
    })
    const write = native.write.bind(native)
    native.write = async (id, token, bytes) => {
      if (id === "machine" && bytes[0] === 127 && bytes[4] === 0) {
        entered()
        await gate
      }
      return write(id, token, bytes)
    }
    const refresh = session.refreshMachine("machine")
    try {
      await reading
      const result = session
        .startAutomaticExtraction({
          machineId: "machine",
          scaleId: "scale",
          doseGrams: 18,
          targetGrams: 36,
          mode: "onlyExtraction",
        })
        .then(
          () => undefined,
          (error: unknown) => error,
        )
      expect(startExtraction).not.toHaveBeenCalled()
      await expect(
        session.startAutomaticExtraction({
          machineId: "machine",
          scaleId: "scale",
          doseGrams: 18,
          targetGrams: 36,
          mode: "onlyExtraction",
        }),
      ).rejects.toMatchObject({ code: "operationActive" })
      const writes = native.written.length
      await session.refreshBatteries()
      expect(native.written).toHaveLength(writes)
      if (condition === "running") native.machineState = 3
      if (condition === "background") await session.suspendAutomaticExtraction()
      release()
      await refresh
      if (condition === "idle") {
        expect(await result).toBeUndefined()
        expect(startExtraction).toHaveBeenCalledTimes(1)
      } else {
        expect(await result).toMatchObject({
          code: condition === "running" ? "operationActive" : "deviceUnavailable",
        })
        expect(startExtraction).not.toHaveBeenCalled()
      }
    } finally {
      release()
      await refresh.catch(() => {})
      await session.dispose()
    }
  },
)

test("automatic extraction binds identities, applies the current profile, and excludes later JS writes", async () => {
  const { native, session } = setup()
  native.discover("machine", "machine")
  native.discover("scale", "scale")
  await session.register("machine", "PCM03SMAX")
  await session.register("scale", "BASIC3")
  const startExtraction = jest.fn(async (_config: string) => {})
  const stopExtraction = jest.fn(async (_reason: string) => {})
  Object.assign(native, {
    startExtraction,
    stopExtraction,
    getExtractionSnapshot: async () => "{}",
  })
  try {
    const writes = native.written.length
    await session.startAutomaticExtraction({
      machineId: "machine",
      scaleId: "scale",
      doseGrams: 18,
      targetGrams: 36,
      mode: "onlyExtraction",
    })
    const config = JSON.parse(startExtraction.mock.calls[0][0])
    expect(config).toMatchObject({
      machineToken: native.links.get("machine"),
      scaleToken: native.links.get("scale"),
      unit: "g",
      preinfusion: { enabled: true, timeSeconds: 2, waitSeconds: 3 },
      machineContext: { targetTemperatureC: 60, temperatureC: 60, pressureSetting: 1 },
    })
    expect(config).not.toHaveProperty("latency")
    expect(config).not.toHaveProperty("profile")
    expect(native.written.length).toBeGreaterThan(writes)
    expect((await session.getState()).devices[0].automaticExtractionProfile).toMatchObject({
      wire: 140,
      unit: "celsius",
      parameters: { pressure: 1, soaking: 2, standstill: 3 },
    })
    const applied = native.written.length
    await session.refreshBatteries()
    expect(native.written).toHaveLength(applied)
    await expect(session.scaleAction("scale", "tare")).rejects.toMatchObject({
      code: "operationActive",
    })
    await expect(session.reconnectSaved()).rejects.toMatchObject({ code: "operationActive" })
    const summary = {
      ...config,
      phase: "completed",
      weightGrams: 36,
      finalGrams: 36,
      stopConfirmed: true,
      reason: "target",
      durationMs: 10000,
      learningApplied: true,
      sampleCount: 1,
    }
    native.emit({
      type: "extraction",
      snapshot: JSON.stringify({ state: summary, samples: [{ elapsedMs: 1000, weightGrams: 36 }] }),
    })
    expect((await session.getState()).automaticExtraction).toMatchObject({
      phase: "completed",
      finalGrams: 36,
    })
    Object.assign(native, {
      getExtractionHistory: async () => JSON.stringify([summary]),
      getExtractionRecord: async () => JSON.stringify({ summary, samples: [] }),
    })
    expect(await session.getExtractionHistory()).toEqual([summary])
    expect((await session.getExtractionRecord(summary.id))?.summary).toEqual(summary)
  } finally {
    await session.dispose()
  }
})

test("heated automatic extraction waits for residual heat to reach the target", async () => {
  const { native, session } = setup()
  native.workParameters = [1, 2, 0, 10, 3, 0, 10]
  native.discover("machine", "machine")
  native.discover("scale", "scale")
  await session.register("machine", "PCM03SMAX")
  await session.register("scale", "BASIC3")
  const startExtraction = jest.fn(async (_config: string) => {})
  Object.assign(native, {
    startExtraction,
    stopExtraction: async () => {},
    getExtractionSnapshot: async () => "{}",
  })
  const profile = {
    wire: temperatureToWire(93, "celsius"),
    unit: "celsius" as const,
    parameters: { pressure: 1, soaking: 2, standstill: 3 },
  }
  try {
    native.machineTemperature = 96
    const starting = session.startAutomaticExtraction({
      machineId: "machine",
      scaleId: "scale",
      doseGrams: 18,
      targetGrams: 36,
      mode: "hotExtraction",
      profile,
    })
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(startExtraction).not.toHaveBeenCalled()
    native.machineTemperature = 93
    await starting
    expect(startExtraction).toHaveBeenCalledTimes(1)
    expect(JSON.parse(startExtraction.mock.calls[0][0]).machineContext).toMatchObject({
      targetTemperatureC: 93,
      temperatureC: 93,
    })
  } finally {
    await session.dispose()
  }
})

test("brew-only automatic extraction does not wait for the temperature target", async () => {
  const { native, session } = setup()
  native.workParameters = [1, 2, 0, 10, 3, 0, 10]
  native.discover("machine", "machine")
  native.discover("scale", "scale")
  await session.register("machine", "PCM03SMAX")
  await session.register("scale", "BASIC3")
  const startExtraction = jest.fn(async (_config: string) => {})
  Object.assign(native, {
    startExtraction,
    stopExtraction: async () => {},
    getExtractionSnapshot: async () => "{}",
  })
  try {
    native.machineTemperature = 96
    await session.startAutomaticExtraction({
      machineId: "machine",
      scaleId: "scale",
      doseGrams: 18,
      targetGrams: 36,
      mode: "onlyExtraction",
      profile: {
        wire: temperatureToWire(93, "celsius"),
        unit: "celsius",
        parameters: { pressure: 1, soaking: 2, standstill: 3 },
      },
    })
    expect(startExtraction).toHaveBeenCalledTimes(1)
  } finally {
    await session.dispose()
  }
})

test.each(["target", "manual"] as const)(
  "automatic extraction applies a preset profile and restores it after %s completion",
  async (reason) => {
    const { native, store, session } = setup()
    native.workParameters = [3, 2, 0, 10, 3, 0, 10, 50, 10, 250, 1, 9]
    native.discover("machine", "machine")
    native.discover("scale", "scale")
    await session.register("machine", "PCM03SMAX")
    await session.register("scale", "BASIC3")
    try {
      await session.setWorkParameters("machine", {
        pressure: 8,
        soaking: 0,
        standstill: 0,
        extraction: 200,
      })
      await session.setTemperature("machine", 93, "celsius")
      await session.savePreset("machine", "Auto profile", 93, "celsius")
      const preset = (await session.getState()).devices[0].presets![0]
      await session.setWorkParameters("machine", {
        pressure: 5,
        soaking: 2,
        standstill: 3,
        extraction: 50,
      })
      await session.setTemperature("machine", 80, "celsius")
      await session.setTemperatureUnit("machine", "fahrenheit")
      await session.selectAutomaticExtractionPreset("machine", preset.id)
      expect((await session.getState()).devices[0]).toMatchObject({
        automaticExtractionProfile: {
          presetId: preset.id,
          name: "Auto profile",
          wire: 199,
          unit: "celsius",
          parameters: { pressure: 8, soaking: 0, standstill: 0, extraction: 200 },
        },
        temperatureSettings: { presetWire: 176 },
        temperatureUnit: "fahrenheit",
        workParameters: {
          pressure: { value: 5 },
          soaking: { value: 2 },
          standstill: { value: 3 },
          extraction: { value: 50 },
        },
      })
      expect(store.load()[0].lastKnown?.automaticExtractionProfile).toMatchObject({
        presetId: preset.id,
        parameters: { pressure: 8, soaking: 0, standstill: 0, extraction: 200 },
      })
      const startExtraction = jest.fn(async (_config: string) => {})
      Object.assign(native, {
        startExtraction,
        stopExtraction: async () => {},
        getExtractionSnapshot: async () => "{}",
      })
      const profile = (await session.getState()).devices[0].automaticExtractionProfile!
      await session.startAutomaticExtraction({
        machineId: "machine",
        scaleId: "scale",
        doseGrams: 18,
        targetGrams: 36,
        mode: "hotExtraction",
        ...(reason === "target" ? { profile } : {}),
      })
      expect((await session.getState()).devices[0]).toMatchObject({
        temperatureSettings: { presetWire: 199 },
        temperatureUnit: "celsius",
        workParameters: {
          pressure: { value: 8 },
          soaking: { value: 0 },
          standstill: { value: 0 },
          extraction: { value: 200 },
        },
      })
      const config = JSON.parse(startExtraction.mock.calls[0][0])
      expect(config).not.toHaveProperty("profile")
      expect(config).toMatchObject({
        machineContext: { targetTemperatureC: 93, pressureSetting: 8 },
        preinfusion: { enabled: false, timeSeconds: 0, waitSeconds: 0 },
      })
      native.emit({
        type: "extraction",
        snapshot: JSON.stringify({
          state: {
            ...config,
            id: "profile-shot",
            startedAt: new Date().toISOString(),
            phase: "completed",
            reason,
            stopConfirmed: true,
            durationMs: 1000,
            weightGrams: 36,
            finalGrams: 36,
            learningApplied: true,
            sampleCount: 1,
          },
          samples: [],
        }),
      })
      const deadline = Date.now() + 5000
      let device = (await session.getState()).devices[0]
      while (
        (device.temperatureSettings?.presetWire !== 176 ||
          device.temperatureUnit !== "fahrenheit" ||
          device.workParameters?.pressure.value !== 5) &&
        Date.now() < deadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 50))
        device = (await session.getState()).devices[0]
      }
      expect(device).toMatchObject({
        temperatureSettings: { presetWire: 176 },
        temperatureUnit: "fahrenheit",
        workParameters: {
          pressure: { value: 5 },
          soaking: { value: 2 },
          standstill: { value: 3 },
          extraction: { value: 50 },
        },
        automaticExtractionProfile: { presetId: preset.id },
      })
    } finally {
      await session.dispose()
    }
  },
)

test("automatic extraction restores the previous settings after a disconnect and delayed reconnect", async () => {
  const { native, session } = setup()
  native.workParameters = [3, 2, 0, 10, 3, 0, 10, 50, 10, 250, 1, 9]
  native.discover("machine", "machine")
  native.discover("scale", "scale")
  await session.register("machine", "PCM03SMAX")
  await session.register("scale", "BASIC3")
  const startExtraction = jest.fn(async (_config: string) => {})
  Object.assign(native, {
    startExtraction,
    stopExtraction: async () => {},
    getExtractionSnapshot: async () => "{}",
  })
  const originalOpen = native.open.bind(native)
  let disconnected = false
  let reconnectOpens = 0
  native.open = async (id, bond, token, probe, gatt, options) => {
    if (disconnected && id === "machine") {
      reconnectOpens += 1
      if (reconnectOpens === 1)
        throw Object.assign(new Error("connectionFailed"), { code: "connectionFailed" })
    }
    return originalOpen(id, bond, token, probe, gatt, options)
  }
  try {
    await session.startAutomaticExtraction({
      machineId: "machine",
      scaleId: "scale",
      doseGrams: 18,
      targetGrams: 36,
      mode: "onlyExtraction",
      profile: {
        wire: temperatureToWire(93, "celsius"),
        unit: "celsius",
        parameters: { pressure: 8, soaking: 0, standstill: 0, extraction: 200 },
      },
    })
    expect((await session.getState()).devices[0]).toMatchObject({
      temperatureSettings: { presetWire: 199 },
      workParameters: {
        pressure: { value: 8 },
        soaking: { value: 0 },
        standstill: { value: 0 },
        extraction: { value: 200 },
      },
    })
    const config = JSON.parse(startExtraction.mock.calls[0][0])
    disconnected = true
    jest.useFakeTimers({ doNotFake: ["performance"] })
    native.emit({ type: "disconnected", id: "machine", token: native.links.get("machine")! })
    native.emit({
      type: "extraction",
      snapshot: JSON.stringify({
        state: {
          ...config,
          phase: "fault",
          reason: "connectionLost",
          stopConfirmed: false,
          durationMs: 1000,
          weightGrams: 0,
          learningApplied: false,
          sampleCount: 0,
        },
        samples: [],
      }),
    })
    // The first reconnect attempt fails and the second one succeeds after the
    // old three-second restore window would already have discarded the job.
    await jest.advanceTimersByTimeAsync(15000)
    expect(reconnectOpens).toBeGreaterThanOrEqual(2)
    expect(
      (await session.getState()).devices.find((device) => device.id === "machine"),
    ).toMatchObject({
      state: "ready",
      temperatureSettings: { presetWire: 140 },
      workParameters: {
        pressure: { value: 3 },
        soaking: { value: 2 },
        standstill: { value: 3 },
        extraction: { value: 50 },
      },
    })
  } finally {
    jest.useRealTimers()
    await session.dispose()
  }
})

test("automatic extraction captures the current settings as the first profile and keeps them", async () => {
  const { native, store, session } = setup()
  native.workParameters = [3, 2, 0, 10, 3, 0, 10, 50, 10, 250, 1, 9]
  native.discover("machine", "machine")
  native.discover("scale", "scale")
  await session.register("machine", "PCM03SMAX")
  await session.register("scale", "BASIC3")
  try {
    await session.ensureAutomaticExtractionProfile("machine")
    const first = (await session.getState()).devices[0].automaticExtractionProfile
    expect(first).toMatchObject({
      wire: 140,
      unit: "celsius",
      parameters: { pressure: 3, soaking: 2, standstill: 3, extraction: 50 },
    })
    expect(store.load()[0].lastKnown?.automaticExtractionProfile).toEqual(first)
    await session.setWorkParameters("machine", {
      pressure: 7,
      soaking: 1,
      standstill: 2,
      extraction: 180,
    })
    await session.setTemperature("machine", 80, "celsius")
    await session.ensureAutomaticExtractionProfile("machine")
    expect((await session.getState()).devices[0].automaticExtractionProfile).toEqual(first)
  } finally {
    await session.dispose()
  }
})

test("automatic extraction stores an edited profile without writing the machine", async () => {
  const { native, store, session } = setup()
  native.workParameters = [3, 2, 0, 10, 3, 0, 10, 50, 10, 250, 1, 9]
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  try {
    const writes = native.written.length
    const profile = {
      wire: 176,
      unit: "celsius" as const,
      parameters: { pressure: 3, soaking: 2, standstill: 3, extraction: 50 },
    }
    await session.setAutomaticExtractionProfile("machine", profile)
    expect((await session.getState()).devices[0].automaticExtractionProfile).toEqual(profile)
    expect(store.load()[0].lastKnown?.automaticExtractionProfile).toEqual(profile)
    expect(native.written).toHaveLength(writes)
  } finally {
    await session.dispose()
  }
})

test("automatic extraction validates a preset profile before changing any machine setting", async () => {
  const { native, session } = setup()
  native.workParameters = [3, 2, 0, 10, 3, 0, 10, 50, 10, 180, 1, 9]
  native.discover("machine", "machine")
  native.discover("scale", "scale")
  await session.register("machine", "PCM03SMAX")
  await session.register("scale", "BASIC3")
  const startExtraction = jest.fn(async (_config: string) => {})
  Object.assign(native, {
    startExtraction,
    stopExtraction: async () => {},
    getExtractionSnapshot: async () => "{}",
  })
  try {
    const writes = native.written.length
    await expect(
      session.startAutomaticExtraction({
        machineId: "machine",
        scaleId: "scale",
        doseGrams: 18,
        targetGrams: 36,
        mode: "hotExtraction",
        profile: {
          name: "Invalid profile",
          wire: 199,
          unit: "celsius",
          parameters: { pressure: 8, soaking: 0, standstill: 0, extraction: 200 },
        },
      }),
    ).rejects.toMatchObject({ code: "invalidSetting" })
    await expect(
      session.startAutomaticExtraction({
        machineId: "machine",
        scaleId: "scale",
        doseGrams: 18,
        targetGrams: 36,
        mode: "hotExtraction",
        profile: {
          name: "Non-finite profile",
          wire: Number.NaN,
          unit: "celsius",
          parameters: { pressure: 8, soaking: 0, standstill: 0, extraction: 200 },
        },
      }),
    ).rejects.toMatchObject({ code: "invalidSetting" })
    expect(native.written).toHaveLength(writes)
    expect(startExtraction).not.toHaveBeenCalled()
    expect((await session.getState()).devices[0].temperatureSettings?.presetWire).toBe(140)
  } finally {
    await session.dispose()
  }
})

test("dev mode simulates automatic extraction without a scale and saves the completed record", async () => {
  const { native, session } = setup({ devMode: true, devSimulationSpeed: 50 })
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  try {
    const writes = native.written.length
    await session.startAutomaticExtraction({
      machineId: "machine",
      scaleId: "",
      doseGrams: 18,
      targetGrams: 36,
      mode: "hotExtraction",
    })
    expect((await session.getState()).devMode).toBe(true)
    const deadline = Date.now() + 8000
    let state = await session.getState()
    while (
      (!state.automaticExtraction ||
        !["completed", "fault"].includes(state.automaticExtraction.phase)) &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      state = await session.getState()
    }
    expect(state.automaticExtraction).toMatchObject({
      phase: "completed",
      reason: "target",
      stopConfirmed: true,
      learningApplied: false,
    })
    expect(state.automaticExtractionSamples?.length).toBeGreaterThan(50)
    const id = state.automaticExtraction!.id
    expect((await session.getExtractionHistory()).some((shot) => shot.id === id)).toBe(true)
    const record = await session.getExtractionRecord(id)
    expect(record?.summary).toMatchObject({
      id,
      phase: "completed",
      reason: "target",
      isExample: false,
    })
    expect(record?.summary.stopFeatures).toBeUndefined()
    expect(record?.samples.length).toBeGreaterThan(50)
    expect(native.written).toHaveLength(writes)
  } finally {
    await session.dispose()
  }
})

test("dev mode manual stop saves the simulated record", async () => {
  const { native, session } = setup({ devMode: true, devSimulationSpeed: 10 })
  native.discover("machine", "machine")
  await session.register("machine", "PCM03SMAX")
  try {
    await session.startAutomaticExtraction({
      machineId: "machine",
      scaleId: "",
      doseGrams: 18,
      targetGrams: 36,
      mode: "onlyExtraction",
    })
    const deadline = Date.now() + 8000
    let state = await session.getState()
    while (
      ((state.automaticExtraction?.durationMs ?? 0) < 6000 ||
        !state.automaticExtractionSamples?.length) &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      state = await session.getState()
    }
    await session.stopAutomaticExtraction()
    state = await session.getState()
    expect(state.automaticExtraction).toMatchObject({
      phase: "completed",
      reason: "manual",
    })
    const id = state.automaticExtraction!.id
    expect((await session.getExtractionHistory()).some((shot) => shot.id === id)).toBe(true)
    expect((await session.getExtractionRecord(id))?.summary.reason).toBe("manual")
  } finally {
    await session.dispose()
  }
})

test("dev mode simulates automatic extraction without any connected device", async () => {
  const { session } = setup({ devMode: true, devSimulationSpeed: 50 })
  try {
    await session.startAutomaticExtraction({
      machineId: "dev-machine",
      scaleId: "dev-simulation",
      doseGrams: 18,
      targetGrams: 36,
      mode: "hotExtraction",
    })
    const initial = await session.getState()
    expect(initial.devMode).toBe(true)
    expect(initial.automaticExtraction).toMatchObject({
      phase: "starting",
      machineId: "dev-machine",
      scaleId: "dev-simulation",
      machineContext: { targetTemperatureC: 93, pressureSetting: 8 },
      preinfusion: { enabled: false, timeSeconds: 0, waitSeconds: 0 },
    })
    const deadline = Date.now() + 8000
    let state = initial
    while (
      (!state.automaticExtraction ||
        !["completed", "fault"].includes(state.automaticExtraction.phase)) &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      state = await session.getState()
    }
    expect(state.automaticExtraction).toMatchObject({
      phase: "completed",
      reason: "target",
      machineId: "dev-machine",
      learningApplied: false,
    })
    const id = state.automaticExtraction!.id
    expect((await session.getExtractionHistory()).some((shot) => shot.id === id)).toBe(true)
    expect((await session.getExtractionRecord(id))?.summary.id).toBe(id)
  } finally {
    await session.dispose()
  }
})

test("automatic extraction requires the rebuilt native module with no JS fallback", async () => {
  const { native, session } = setup()
  native.discover("machine", "machine")
  native.discover("scale", "scale")
  await session.register("machine", "PCM03SMAX")
  await session.register("scale", "BASIC3")
  try {
    const writes = native.written.length
    await expect(
      session.startAutomaticExtraction({
        machineId: "machine",
        scaleId: "scale",
        doseGrams: 18,
        targetGrams: 36,
        mode: "onlyExtraction",
      }),
    ).rejects.toMatchObject({ code: "deviceUnavailable" })
    expect(native.written).toHaveLength(writes)
  } finally {
    await session.dispose()
  }
})

test("history deletion removes native and legacy copies and clears the last result", async () => {
  const { native, session, values, extractionStore } = setup()
  const record = exampleExtraction()
  record.summary = { ...record.summary, id: "saved", isExample: false }
  values.set("espr.extraction.index.v1", JSON.stringify(["saved"]))
  values.set("espr.extraction.shot.v1.saved", JSON.stringify(record))
  values.set(
    `espr.extraction.model.v1.${record.summary.modelKey}`,
    JSON.stringify(record.summary.model),
  )
  let present = true
  const remove = jest.fn(async (_id: string, _seeds: string) => {
    present = false
  })
  Object.assign(native, {
    deleteExtractionRecord: remove,
    getExtractionHistory: async () => JSON.stringify(present ? [record.summary] : []),
    getExtractionRecord: async () => (present ? JSON.stringify(record) : null),
  })
  native.emit({
    type: "extraction",
    snapshot: JSON.stringify({ state: record.summary, samples: record.samples }),
  })
  try {
    await session.deleteExtractionRecord("saved")
    expect(remove).toHaveBeenCalledWith(
      "saved",
      JSON.stringify({ [record.summary.modelKey]: record.summary.model }),
    )
    expect(await session.getExtractionHistory()).toEqual([])
    expect(await session.getExtractionRecord("saved")).toBeUndefined()
    expect((await session.getState()).automaticExtraction).toBeUndefined()
    expect(extractionStore.loadModel(record.summary.modelKey)).toEqual(record.summary.model)
  } finally {
    await session.dispose()
  }
})
test("model rebuilding forwards legacy records to Rust and requires native support", async () => {
  const { native, session, values, extractionStore } = setup()
  const record = exampleExtraction()
  record.summary = { ...record.summary, id: "legacy", isExample: false }
  values.set("espr.extraction.index.v1", JSON.stringify(["legacy"]))
  values.set("espr.extraction.shot.v1.legacy", JSON.stringify(record))
  try {
    await expect(session.deleteExtractionRecord("legacy")).rejects.toMatchObject({
      code: "deviceUnavailable",
    })
    expect(extractionStore.loadShot("legacy")).toEqual(record)
    const retrain = jest.fn(async (_records: string) =>
      JSON.stringify({ trainedShots: 1, modelCount: 1, excludedShots: 0 }),
    )
    Object.assign(native, { retrainExtractionModels: retrain })
    expect(await session.retrainExtractionModels()).toEqual({
      trainedShots: 1,
      modelCount: 1,
      excludedShots: 0,
    })
    expect(JSON.parse(retrain.mock.calls[0][0])).toEqual([record])
    native.emit({
      type: "extraction",
      snapshot: JSON.stringify({ state: { ...record.summary, phase: "extracting" }, samples: [] }),
    })
    await expect(session.retrainExtractionModels()).rejects.toMatchObject({
      code: "operationActive",
    })
    await expect(session.deleteExtractionRecord("legacy")).rejects.toMatchObject({
      code: "operationActive",
    })
    expect(retrain).toHaveBeenCalledTimes(1)
  } finally {
    native.emit({
      type: "extraction",
      snapshot: JSON.stringify({ state: record.summary, samples: [] }),
    })
    await session.dispose()
  }
})

test("explicit failure save delegates to native and preserves failures in the history list", async () => {
  const { native, session } = setup()
  const save = jest.fn(async () => {})
  const summary = {
    ...exampleExtraction().summary,
    id: "failed-save",
    phase: "fault",
    reason: "invalidSample",
    manuallySaved: true,
  }
  Object.assign(native, {
    saveFailedExtractionRecord: save,
    getExtractionHistory: async () => JSON.stringify([summary]),
  })
  try {
    await session.saveFailedExtractionRecord("failed-save")
    expect(save).toHaveBeenCalledWith("failed-save")
    expect(await session.getExtractionHistory()).toContainEqual(summary)
    native.emit({
      type: "extraction",
      snapshot: JSON.stringify({ state: { ...summary, phase: "extracting" }, samples: [] }),
    })
    await expect(session.saveFailedExtractionRecord("failed-save")).rejects.toMatchObject({
      code: "operationActive",
    })
    expect(save).toHaveBeenCalledTimes(1)
  } finally {
    native.emit({ type: "extraction", snapshot: JSON.stringify({ state: summary, samples: [] }) })
    await session.dispose()
  }
})

test("failure inclusion is saved natively without rebuilding and is locked during extraction", async () => {
  const { native, session } = setup()
  const record = exampleExtraction()
  record.summary = {
    ...record.summary,
    id: "saved-failure",
    phase: "fault",
    manuallySaved: true,
    includeInRetraining: true,
  }
  const save = jest.fn(async (_id: string, _included: boolean) => JSON.stringify(record))
  try {
    await expect(
      session.setExtractionLearningInclusion("saved-failure", true),
    ).rejects.toMatchObject({ code: "deviceUnavailable" })
    Object.assign(native, { setExtractionLearningInclusion: save })
    expect(await session.setExtractionLearningInclusion("saved-failure", true)).toEqual(record)
    expect(save).toHaveBeenCalledWith("saved-failure", true)
    native.emit({
      type: "extraction",
      snapshot: JSON.stringify({ state: { ...record.summary, phase: "extracting" }, samples: [] }),
    })
    await expect(
      session.setExtractionLearningInclusion("saved-failure", false),
    ).rejects.toMatchObject({ code: "operationActive" })
    expect(save).toHaveBeenCalledTimes(1)
  } finally {
    native.emit({
      type: "extraction",
      snapshot: JSON.stringify({ state: record.summary, samples: [] }),
    })
    await session.dispose()
  }
})

test("BOOKOO Themis Ultra registers over its GATT profile, streams weight/flow/timer/battery, and accepts commands", async () => {
  const { native, store, session } = setup()
  const wait = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms))
  native.emit({
    type: "discovery",
    id: "bookoo",
    name: "BOOKOO_SC U 715097",
    rssi: -40,
    services: ["00000ffe-0000-1000-8000-00805f9b34fb"],
  })
  try {
    await session.selectDevice("bookoo", "BOOKOO_THEMIS_ULTRA")
    await wait()
    expect(native.profiles[0]).toMatchObject({
      id: "bookoo",
      requiresBond: false,
      gatt: {
        service: "00000ffe-0000-1000-8000-00805f9b34fb",
        notify: "0000ff11-0000-1000-8000-00805f9b34fb",
        write: "0000ff12-0000-1000-8000-00805f9b34fb",
      },
      options: { mtu: 247, settleMs: 0 },
    })
    // Registration accepts the best-effort Ultra firmware probe and the 0x0B stream.
    expect(native.written).toEqual([[0x03, 0x0a, 0x0a, 0x00, 0x00, 0x03]])
    expect(native.pairingProbes).toEqual([])
    expect(store.save).toHaveBeenCalled()
    expect((await session.getState()).devices[0]).toMatchObject({
      registered: true,
      model: "BOOKOO_THEMIS_ULTRA",
      category: "scale",
      state: "ready",
      unit: "g",
    })
    native.bookooMeasurement("bookoo", {
      weightGrams: 18.2,
      flowGramsPerSecond: 2.5,
      timerMilliseconds: 12345,
      battery: 77,
      unitRaw: 1,
    })
    await wait()
    expect((await session.getState()).devices[0]).toMatchObject({
      weightGrams: 18.2,
      flowGramsPerSecond: 2.5,
      timerSeconds: 12.345,
      timerSource: "device",
      battery: 77,
      unit: "g",
    })
    const writesBeforeRefresh = native.written.length
    await session.refreshBattery("bookoo")
    expect(native.written).toHaveLength(writesBeforeRefresh)
    await session.scaleAction("bookoo", "tare")
    expect(native.written.at(-1)).toEqual([0x03, 0x0a, 0x01, 0x00, 0x00, 0x08])
    await session.scaleAction("bookoo", "startTimer")
    expect(native.written.at(-1)).toEqual([0x03, 0x0a, 0x04, 0x00, 0x00, 0x0d])
    await session.scaleAction("bookoo", "pauseTimer")
    expect(native.written.at(-1)).toEqual([0x03, 0x0a, 0x05, 0x00, 0x00, 0x0c])
    await session.scaleAction("bookoo", "resetTimer")
    expect(native.written.at(-1)).toEqual([0x03, 0x0a, 0x06, 0x00, 0x00, 0x0f])
    expect((await session.getState()).devices[0]).toMatchObject({
      timerSource: "device",
      timerSeconds: 0,
      timerRunning: false,
      timerPaused: false,
    })
  } finally {
    await session.dispose()
  }
})

test("BOOKOO Themis Ultra registers from measurement evidence when its firmware query is unanswered", async () => {
  const { native, store, session } = setup()
  const wait = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms))
  native.answerBookooFirmware = false
  native.emit({
    type: "discovery",
    id: "bookoo",
    name: "BOOKOO_SC_U 955927",
    rssi: -40,
    services: ["00000ffe-0000-1000-8000-00805f9b34fb"],
  })
  try {
    await session.selectDevice("bookoo")
    await wait()
    expect(native.written).toContainEqual([0x03, 0x0a, 0x0a, 0x00, 0x00, 0x03])
    expect(store.save).toHaveBeenCalled()
    expect((await session.getState()).devices[0]).toMatchObject({
      registered: true,
      model: "BOOKOO_THEMIS_ULTRA",
      category: "scale",
      state: "ready",
    })
    native.bookooMeasurement("bookoo", {
      weightGrams: 12.3,
      flowGramsPerSecond: 0,
      battery: 66,
    })
    await wait()
    expect((await session.getState()).devices[0]).toMatchObject({
      weightGrams: 12.3,
      battery: 66,
    })
    await session.scaleAction("bookoo", "tare")
    expect(native.written.at(-1)).toEqual([0x03, 0x0a, 0x01, 0x00, 0x00, 0x08])
  } finally {
    await session.dispose()
  }
})

test("BOOKOO Themis Mini registers from first measurement evidence without sending commands", async () => {
  const { native, session } = setup()
  native.emit({
    type: "discovery",
    id: "bookoo",
    name: "BOOKOO_SC 1A2B",
    rssi: -42,
    services: [],
  })
  try {
    await session.selectDevice("bookoo")
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(native.written).toEqual([])
    expect((await session.getState()).devices[0]).toMatchObject({
      registered: true,
      model: "BOOKOO_THEMIS_MINI",
      category: "scale",
      state: "ready",
    })
    native.bookooMeasurement("bookoo", { weightGrams: 3.4, flowGramsPerSecond: 0, battery: 50 })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect((await session.getState()).devices[0]).toMatchObject({
      weightGrams: 3.4,
      battery: 50,
    })
  } finally {
    await session.dispose()
  }
})

test("Felicita registers the selected model without bonding, streams battery, and runs an app timer", async () => {
  const { native, session } = setup()
  const wait = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms))
  native.emit({
    type: "discovery",
    id: "felicita",
    name: "FELICITA",
    rssi: -45,
    services: ["0000ffe0-0000-1000-8000-00805f9b34fb"],
  })
  try {
    await session.selectDevice("felicita", "FELICITA_INCLINE")
    await wait()
    expect(native.profiles[0]).toMatchObject({
      id: "felicita",
      requiresBond: false,
      gatt: {
        service: "0000ffe0-0000-1000-8000-00805f9b34fb",
        notify: "0000ffe1-0000-1000-8000-00805f9b34fb",
        write: "0000ffe1-0000-1000-8000-00805f9b34fb",
      },
      options: { mtu: 247, settleMs: 0 },
    })
    expect(native.written).toEqual([])
    expect((await session.getState()).devices[0]).toMatchObject({
      registered: true,
      model: "FELICITA_INCLINE",
      category: "scale",
      state: "ready",
      battery: 55,
      unit: "g",
    })
    native.felicitaMeasurement("felicita", { weightGrams: 12.3, batteryRaw: 154 })
    await wait()
    expect((await session.getState()).devices[0]).toMatchObject({
      weightGrams: 12.3,
      flowGramsPerSecond: null,
      battery: 86,
      unit: "g",
    })
    await session.scaleAction("felicita", "startTimer")
    expect(native.written.at(-1)).toEqual([0x52])
    expect((await session.getState()).devices[0]).toMatchObject({
      timerSource: "app",
      timerRunning: true,
      timerPaused: false,
    })
    await session.scaleAction("felicita", "pauseTimer")
    expect(native.written.at(-1)).toEqual([0x53])
    expect((await session.getState()).devices[0]).toMatchObject({
      timerSource: "app",
      timerRunning: false,
      timerPaused: true,
    })
    await session.scaleAction("felicita", "resetTimer")
    expect(native.written.at(-1)).toEqual([0x43])
    expect((await session.getState()).devices[0]).toMatchObject({
      timerSource: "app",
      timerSeconds: 0,
      timerRunning: false,
      timerPaused: false,
    })
    await session.scaleAction("felicita", "tare")
    expect(native.written.at(-1)).toEqual([0x54])
  } finally {
    await session.dispose()
  }
})

test("Felicita timer mode auto-starts on a weight rise and ignores measurements for elapsed time", async () => {
  const { native, session } = setup()
  const wait = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms))
  native.emit({ type: "discovery", id: "felicita", name: "FELICITA", rssi: -40, services: [] })
  try {
    await session.selectDevice("felicita", "FELICITA_PARALLEL")
    await wait()
    await session.setScaleTimerMode("felicita", true)
    native.felicitaMeasurement("felicita", { weightGrams: 0 })
    await wait()
    expect((await session.getState()).devices[0].timerRunning).toBe(false)
    native.felicitaMeasurement("felicita", { weightGrams: 5 })
    await wait(30)
    const state = (await session.getState()).devices[0]
    expect(state).toMatchObject({ timerMode: true, timerRunning: true, timerSource: "app" })
    expect(native.written).toContainEqual([0x52])
    expect(state.weightGrams).toBe(5)
    // Notification frames never carry a device timer and cannot overwrite the app timer.
    const elapsed = state.timerSeconds ?? 0
    await wait(30)
    native.felicitaMeasurement("felicita", { weightGrams: 6 })
    await wait()
    const later = (await session.getState()).devices[0]
    expect(later.timerRunning).toBe(true)
    expect(later.timerSeconds ?? 0).toBeGreaterThanOrEqual(elapsed)
  } finally {
    await session.dispose()
  }
})

test("streaming BOOKOO/Felicita telemetry disconnects on a stale stream without writing queries", async () => {
  const { native, session } = setup({
    driverOptions: { timeoutMs: 80, minWriteGapMs: 20, initializePauseMs: 0 },
  })
  native.emit({ type: "discovery", id: "felicita", name: "FELICITA", rssi: -40, services: [] })
  try {
    await session.selectDevice("felicita", "FELICITA_ARC")
    await new Promise((resolve) => setTimeout(resolve, 10))
    const writes = native.written.length
    native.felicitaMeasurement("felicita", { weightGrams: 1 })
    await session.refreshBattery("felicita")
    expect(native.written).toHaveLength(writes)
    await new Promise((resolve) => setTimeout(resolve, 120))
    await expect(session.refreshBattery("felicita")).rejects.toMatchObject({ code: "timeout" })
    expect((await session.getState()).devices[0]).toMatchObject({
      state: "disconnected",
      battery: null,
      weightGrams: null,
    })
    expect(native.written).toHaveLength(writes)
  } finally {
    await session.dispose()
  }
})

test("automatic extraction binds BOOKOO and Felicita scale identity and unit", async () => {
  const { native, session } = setup()
  native.discover("machine", "machine")
  native.emit({ type: "discovery", id: "scale", name: "FELICITA", rssi: -40, services: [] })
  const start = jest.fn(async (_config: string) => {})
  Object.assign(native, {
    startExtraction: start,
    stopExtraction: jest.fn(async (_reason: string) => {}),
    getExtractionSnapshot: async () => "{}",
  })
  try {
    await session.register("machine", "PCM03SMAX")
    await session.register("scale", "FELICITA_ARC")
    await new Promise((resolve) => setTimeout(resolve, 10))
    await session.startAutomaticExtraction({
      machineId: "machine",
      scaleId: "scale",
      doseGrams: 18,
      targetGrams: 36,
      mode: "onlyExtraction",
    })
    expect(start).toHaveBeenCalledTimes(1)
    expect(JSON.parse(start.mock.calls[0][0])).toMatchObject({
      scaleModel: "FELICITA_ARC",
      unit: "g",
      machineModel: "PCM03SMAX",
    })
  } finally {
    await session.dispose()
  }
})
