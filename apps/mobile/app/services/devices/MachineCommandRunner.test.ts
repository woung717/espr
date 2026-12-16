import {
  CommandTimeoutError,
  PCM_MODE_STATES,
  temperatureToWire,
  type Appointment,
  type PcmMode,
  type WorkParameters,
} from "@espr/happygo-ble"

import type { DeviceRecord } from "@/services/devices/types"

import { MachineCommandRunner, type MachineCommandHost } from "./MachineCommandRunner"

const originalWork = { pressure: 8, soaking: 1, standstill: 2, extraction: 210 }

function machine(): DeviceRecord {
  return {
    id: "machine-1",
    name: "PCM",
    model: "PCM03",
    category: "machine",
    registered: true,
    state: "ready",
    operation: "idle",
    machineState: 1,
    temperatureSettings: {
      kind: "temperatureSettings",
      minWire: 100,
      maxWire: 200,
      presetWire: 140,
      raw: new Uint8Array(),
    },
    workParameters: {
      kind: "workParameters",
      pressure: { min: 0, max: 10, value: originalWork.pressure },
      soaking: { min: 0, max: 5, value: originalWork.soaking },
      standstill: { min: 0, max: 5, value: originalWork.standstill },
      extraction: { min: 200, max: 300, value: originalWork.extraction },
      extended: true,
      raw: new Uint8Array(),
    },
    presets: [],
  }
}

function harness() {
  const record = machine()
  const patches: Partial<DeviceRecord>[] = []
  let appointment: Appointment = {
    mode: "hotWater",
    hour: 8,
    minute: 30,
    tip: "alarm",
    beepIndex: 1,
    enabled: true,
  }
  const driver = {
    status: { errorCode: 0, stateCode: 1 },
    syncTime: jest.fn(async () => {}),
    setAppointment: jest.fn(async () => {}),
    getAppointment: jest.fn(async () => ({
      response: { kind: "appointment", value: appointment },
    })),
    getTemperatureSettings: jest.fn(async () => {}),
    getWorkParameters: jest.fn(async () => {}),
    getDeviceState: jest.fn(async () => {}),
    setWork: jest.fn(async (enabled: boolean, mode: PcmMode) => {
      driver.status.stateCode = enabled ? PCM_MODE_STATES[mode] : 0
    }),
    setTemperature: jest.fn(async (value: number, unit: "celsius" | "fahrenheit") => {
      record.temperatureSettings!.presetWire = temperatureToWire(value, unit)
      return { response: { kind: "temperatureSettings" } }
    }),
    setWorkParameters: jest.fn(async (value: WorkParameters) => {
      for (const key of Object.keys(value) as (keyof WorkParameters)[]) {
        const setting = record.workParameters?.[key]
        if (setting && value[key] !== undefined) setting.value = value[key]!
      }
    }),
  }
  const errors: string[] = []
  const host: MachineCommandHost = {
    device: () => record,
    patch: (id, patch) => {
      Object.assign(record, patch)
    },
    savePatch: (id, patch) => {
      patches.push(patch)
      Object.assign(record, patch)
    },
    activeOperation: () => (record.operation && record.operation !== "idle" ? record : undefined),
    rememberOperation: (id, operation, mode) => {
      record.operation = operation
      if (mode) record.operationMode = mode
    },
    machineCommand: async (id, action) => {
      await action(driver as never)
    },
    automaticActive: () => false,
    busy: () => false,
    disposed: () => false,
    error: (code) => errors.push(code),
  }
  return {
    record,
    driver,
    host,
    patches,
    errors,
    setAppointment: (value: Appointment) => {
      appointment = value
    },
  }
}

describe("MachineCommandRunner", () => {
  test("syncClock writes the device clock and records the timestamp", async () => {
    const { record, driver, host } = harness()
    const date = new Date("2026-11-30T07:00:00.000Z")
    await new MachineCommandRunner(host).syncClock("machine-1", date)
    expect(driver.syncTime).toHaveBeenCalledWith(date)
    expect(record.clockSyncedAt).toBe(date.toISOString())
  })

  test("setAppointment validates before writing and verifies the round trip", async () => {
    const { record, driver, host, setAppointment } = harness()
    const value: Appointment = {
      mode: "hotExtraction",
      hour: 9,
      minute: 15,
      tip: "silent",
      beepIndex: 0,
      enabled: false,
    }
    setAppointment(value)
    await new MachineCommandRunner(host).setAppointment("machine-1", value)
    expect(driver.syncTime).toHaveBeenCalled()
    expect(driver.setAppointment).toHaveBeenCalledWith(value)
    expect(record.clockSyncedAt).toBeDefined()

    await expect(
      new MachineCommandRunner(host).setAppointment("machine-1", { ...value, hour: 24 }),
    ).rejects.toThrow(RangeError)
  })

  test("setAppointment rejects active operations and mismatched readback", async () => {
    const { record, driver, host, setAppointment } = harness()
    const value: Appointment = {
      mode: "hotWater",
      hour: 7,
      minute: 0,
      tip: "alarm",
      beepIndex: 2,
      enabled: true,
    }
    setAppointment(value)
    await expect(
      new MachineCommandRunner(host).setAppointment("machine-1", value),
    ).resolves.toBeUndefined()
    record.operation = "running"
    await expect(new MachineCommandRunner(host).setAppointment("machine-1", value)).rejects.toThrow(
      "operationActive",
    )
    record.operation = "idle"
    setAppointment({ ...value, minute: 1 })
    await expect(new MachineCommandRunner(host).setAppointment("machine-1", value)).rejects.toThrow(
      "invalidData",
    )
    expect(driver.getAppointment).toHaveBeenCalled()
  })

  test("setWorkParameters writes and verifies every supported field", async () => {
    const { record, driver, host } = harness()
    await new MachineCommandRunner(host).setWorkParameters("machine-1", originalWork)
    expect(driver.setWorkParameters).toHaveBeenCalledWith(originalWork)
    expect(record.workParameters?.pressure.value).toBe(8)
    expect(record.workParameters?.extraction?.value).toBe(210)

    await expect(
      new MachineCommandRunner(host).setWorkParameters("machine-1", {
        ...originalWork,
        extraction: 215,
      }),
    ).rejects.toThrow("invalidSetting")
    record.operation = "running"
    await expect(
      new MachineCommandRunner(host).setWorkParameters("machine-1", originalWork),
    ).rejects.toThrow("operationActive")
  })

  test("startOperation rejects unsupported modes and machine errors before writing", async () => {
    const { driver, host, patches } = harness()
    const runner = new MachineCommandRunner(host)
    await expect(runner.startOperation("machine-1", "unknown" as never)).rejects.toThrow(
      "invalidSetting",
    )
    driver.status.errorCode = 1
    await expect(runner.startOperation("machine-1", "hotExtraction")).rejects.toThrow(
      "operationActive",
    )
    expect(patches.some((patch) => patch.operation === "starting")).toBe(false)
  })

  test("startOperation writes work and confirms the running state", async () => {
    const { driver, host, patches } = harness()
    await new MachineCommandRunner(host).startOperation("machine-1", "onlyExtraction")
    expect(driver.getDeviceState).toHaveBeenCalled()
    expect(driver.setWork).toHaveBeenCalledWith(true, "onlyExtraction")
    expect(patches).toContainEqual({ operation: "starting", operationMode: "onlyExtraction" })
  })

  test("stopOperation tolerates a missing stop receipt but not a failed confirmation", async () => {
    const { record, host } = harness()
    record.operation = "running"
    record.operationMode = "hotWater"
    const runner = new MachineCommandRunner(host)
    await runner.stopOperation("machine-1")
    expect(record.operation).toBe("stopping")

    const timeout = harness()
    timeout.record.operation = "running"
    timeout.record.operationMode = "hotWater"
    timeout.driver.setWork.mockRejectedValueOnce(new CommandTimeoutError())
    timeout.driver.status.stateCode = 0
    await new MachineCommandRunner(timeout.host).stopOperation("machine-1")
    expect(timeout.record.operation).toBe("stopping")

    const failed = harness()
    failed.record.operation = "running"
    failed.driver.setWork.mockRejectedValueOnce(new Error("nope"))
    await expect(new MachineCommandRunner(failed.host).stopOperation("machine-1")).rejects.toThrow(
      "stopUnconfirmed",
    )
    expect(failed.record.operation).toBe("checkDevice")
  })

  test("setTemperature writes the wire target and rejects mismatched readback", async () => {
    const { record, driver, host } = harness()
    const runner = new MachineCommandRunner(host)
    await runner.setTemperature("machine-1", 80, "celsius")
    expect(driver.setTemperature).toHaveBeenCalledWith(80, "celsius")
    expect(record.temperatureSettings?.presetWire).toBe(176)

    driver.setTemperature.mockImplementationOnce(async () => ({
      response: { kind: "temperatureSettings" },
    }))
    await expect(runner.setTemperature("machine-1", 85, "celsius")).rejects.toThrow("invalidData")
  })

  test("presets validate ranges and can be saved and removed", async () => {
    const { record, host } = harness()
    const runner = new MachineCommandRunner(host)
    await runner.savePreset("machine-1", "Morning", 80, "celsius")
    expect(record.presets?.[0]).toMatchObject({
      name: "Morning",
      wire: 176,
      unit: "celsius",
      parameters: originalWork,
    })
    expect(() => runner.savePreset("machine-1", " ", 80, "celsius")).toThrow("invalidData")
    expect(() => runner.savePreset("machine-1", "Hot", 500, "celsius")).toThrow(RangeError)
    runner.removePreset("machine-1", record.presets![0].id)
    expect(record.presets).toEqual([])
  })

  test("applyPreset applies temperature and work, then stores the display unit", async () => {
    const { record, driver, host, patches } = harness()
    record.presets = [
      {
        id: "preset-1",
        createdAt: "2026-11-30T07:00:00.000Z",
        name: "Morning",
        wire: 158,
        unit: "fahrenheit",
        parameters: { pressure: 9, soaking: 0, standstill: 1, extraction: 220 },
      },
    ]
    const runner = new MachineCommandRunner(host)
    await runner.applyPreset("machine-1", "preset-1")
    expect(driver.setTemperature).toHaveBeenCalledWith(158, "fahrenheit")
    expect(driver.setWorkParameters).toHaveBeenCalledWith({
      pressure: 9,
      soaking: 0,
      standstill: 1,
      extraction: 220,
    })
    expect(patches).toContainEqual({ temperatureUnit: "fahrenheit" })
    await expect(runner.applyPreset("machine-1", "missing")).rejects.toThrow("invalidSetting")
    expect(record.temperatureUnit).toBe("fahrenheit")
  })

  test("startPreheat rejects unavailable machines and out-of-range targets", async () => {
    const { record, host } = harness()
    const runner = new MachineCommandRunner(host)
    await expect(runner.startPreheat("machine-1", 500, "celsius", true)).rejects.toThrow(
      "invalidSetting",
    )
    record.registered = false
    await expect(runner.startPreheat("machine-1", 80, "celsius", true)).rejects.toThrow(
      "deviceUnavailable",
    )
  })

  test("startPreheat runs at the chosen target and restores the previous recipe", async () => {
    jest.useFakeTimers()
    try {
      const { record, driver, host } = harness()
      const runner = new MachineCommandRunner(host)
      await runner.startPreheat("machine-1", 80, "celsius", true)
      expect(record.preheating).toBe(true)
      expect(record.preheatTemperature).toEqual({ value: 80, unit: "celsius" })
      expect(record.preheatExtraction).toBe(true)
      expect(record.temperatureSettings?.presetWire).toBe(176)
      expect(record.workParameters?.extraction?.value).toBe(200)
      expect(driver.setWork).toHaveBeenCalledWith(true, "hotExtraction")

      record.operation = "idle"
      runner.onStatus("machine-1", 0)
      await jest.advanceTimersByTimeAsync(250)
      expect(record.temperatureSettings?.presetWire).toBe(140)
      expect(record.workParameters?.soaking.value).toBe(originalWork.soaking)
      expect(record.workParameters?.extraction?.value).toBe(originalWork.extraction)
      expect(record.preheating).toBe(false)
    } finally {
      jest.useRealTimers()
    }
  })

  test("startPreheat can use the heating-only mode", async () => {
    const { record, driver, host } = harness()
    const runner = new MachineCommandRunner(host)
    await runner.startPreheat("machine-1", 80, "celsius", false)
    expect(record).toMatchObject({
      operationMode: "hotWater",
      preheating: true,
      preheatTemperature: { value: 80, unit: "celsius" },
      preheatExtraction: false,
    })
    expect(driver.setWork).toHaveBeenCalledWith(true, "hotWater")
  })

  test("automatic restore status does not leave a stale preheat phase", async () => {
    jest.useFakeTimers()
    try {
      const { record, host } = harness()
      const runner = new MachineCommandRunner(host)
      await runner.applyAutomaticRecipe(record, {
        wire: temperatureToWire(93, "celsius"),
        unit: "celsius",
        parameters: { pressure: 8, soaking: 0, standstill: 0, extraction: 200 },
      })
      runner.onStatus("machine-1", 1)
      runner.queueAutomaticRestore(0)
      await jest.advanceTimersByTimeAsync(1)
      expect(record.temperatureSettings?.presetWire).toBe(140)
      expect(record.workParameters?.pressure.value).toBe(originalWork.pressure)
      await expect(runner.startPreheat("machine-1", 80, "celsius", true)).resolves.toBeUndefined()
      expect(record.preheating).toBe(true)
    } finally {
      jest.useRealTimers()
    }
  })
})
