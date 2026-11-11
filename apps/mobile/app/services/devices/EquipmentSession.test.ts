import { crc16 } from "@espr/blackmirror-ble"
import { encodeFrame } from "@espr/happygo-ble"

import { EquipmentSession, type SavedDevice } from "./EquipmentSession"
import type { BleEvent, NativeBle } from "../../../modules/device-session/NativeBle"

class NativePeer implements NativeBle {
  listeners = new Set<(event: BleEvent) => void>()
  links = new Map<string, string>()
  written: number[][] = []
  pairingProbes: number[][] = []
  bondGate?: Promise<void>
  failBond = false
  wrongModel = false
  unit = 0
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
  async open(id: string, requiresBond: boolean, token: string, pairingProbe: number[]) {
    this.links.set(id, token)
    if (requiresBond) {
      this.pairingProbes.push(pairingProbe)
      this.emit({ type: "phase", id, token, phase: "pairing" })
      if (this.failBond) throw Object.assign(new Error("pairingFailed"), { code: "pairingFailed" })
      await this.bondGate
    }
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
  async write(id: string, _token: string, bytes: number[]) {
    this.written.push(bytes)
    if (bytes[0] === 127) {
      const code = bytes[4]
      const project = this.wrongModel ? "unknown" : this.reportedMachine
      const payload =
        code === 8
          ? [0, 1, 65, 1, 66, project.length, ...Array.from(project, (c) => c.charCodeAt(0))]
          : code === 0
            ? [0, 50, 0, 60, 0, 0]
            : code === 0x15
              ? [200, 100, 140]
              : code === 0x17
                ? [1, 2, 0, 10, 3, 0, 10]
                : code === 0x24
                  ? [0, 8, 30, 0, 0, 1]
                  : [1]
      this.data(id, [...encodeFrame(code, payload, 126)])
    } else {
      const code = bytes[3]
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
  native.open = async (id, bond, token, probe) => {
    if (++opens === 2) {
      secondOpen()
      await opening
    }
    await originalOpen(id, bond, token, probe)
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
