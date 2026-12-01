import type { DeviceRecord } from "@/services/devices/types"
import { DEV_DEFAULT_PROFILE } from "@/services/extraction/devSimulation"
import type { NativeExtractionController } from "@/services/extraction/NativeExtractionController"
import { modelKey } from "@/services/extraction/types"
import type {
  ExtractionProfile,
  ExtractionRecord,
  ExtractionStore,
  ExtractionSummary,
  StartExtractionRequest,
} from "@/services/extraction/types"

import { DevExtractionSimulator, type DevExtractionHost } from "./DevExtractionSimulator"

const config = {
  machineId: "machine",
  scaleId: "scale",
  mode: "hotExtraction" as const,
  doseGrams: 18,
  targetGrams: 36,
}
const baseConfig = {
  machineId: "machine",
  scaleId: "scale",
  mode: "hotExtraction" as const,
  doseGrams: 18,
  targetGrams: 36,
}

function machine(overrides: Partial<DeviceRecord> = {}): DeviceRecord {
  return {
    id: "machine",
    name: "PCM",
    model: "PCM03SMAX",
    category: "machine",
    registered: true,
    state: "ready",
    firmware: "1.0.6",
    temperatureSettings: {
      kind: "temperatureSettings",
      minWire: 100,
      maxWire: 200,
      presetWire: 158,
      raw: new Uint8Array(),
    },
    workParameters: {
      kind: "workParameters",
      pressure: { min: 0, max: 10, value: 8 },
      soaking: { min: 0, max: 5, value: 1 },
      standstill: { min: 0, max: 5, value: 0 },
      extraction: { min: 200, max: 300, value: 200 },
      extended: true,
      raw: new Uint8Array(),
    },
    ...overrides,
  }
}

function harness(overrides: Partial<DevExtractionHost> = {}) {
  const snapshots: { state: ExtractionSummary; samples: unknown[] }[] = []
  const saved: ExtractionRecord[] = []
  const automatic = {
    receive: jest.fn((encoded: string) =>
      snapshots.push(JSON.parse(encoded) as { state: ExtractionSummary; samples: unknown[] }),
    ),
    history: jest.fn(async () => []),
    record: jest.fn(async (_id: string): Promise<ExtractionRecord | undefined> => undefined),
  }
  const store: ExtractionStore = {
    saveShot: jest.fn((record: ExtractionRecord) => saved.push(record)),
    deleteShot: jest.fn(),
    loadModel: jest.fn(() => undefined),
    listShots: jest.fn(() => []),
    loadShot: jest.fn(() => undefined),
  }
  const restored: number[] = []
  const host: DevExtractionHost = {
    automatic: automatic as unknown as NativeExtractionController,
    extractionStore: store,
    devSimulationSpeed: 50,
    isAlive: () => true,
    awaitBackgroundReads: async () => {},
    selectedMachine: () => undefined,
    device: () => undefined,
    saveAutomaticProfile: jest.fn(),
    restoreAutomaticSettings: async () => {
      restored.push(1)
    },
    reportStorageFailure: jest.fn(),
    ...overrides,
  }
  return {
    simulator: new DevExtractionSimulator(host),
    host,
    automatic,
    store,
    snapshots,
    saved,
    restored,
  }
}

describe("DevExtractionSimulator", () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  test("publishes a starting snapshot, plays the curve and saves the completed shot", async () => {
    const { simulator, store, snapshots, saved } = harness()
    await simulator.start(config, baseConfig)
    expect(snapshots[0].state.phase).toBe("starting")
    expect(store.loadModel).toHaveBeenCalledWith(
      modelKey({
        ...baseConfig,
        machineModel: "PCM03SMAX",
        scaleModel: "BASIC3",
        machineFirmware: "dev-simulation",
        scaleFirmware: "dev-simulation",
        sensor: undefined,
      }),
    )
    await jest.advanceTimersByTimeAsync(1000)
    expect(snapshots.at(-1)?.state.phase).toBe("completed")
    expect(snapshots.at(-1)?.samples.length).toBeGreaterThan(0)
    expect(saved).toHaveLength(1)
    expect(saved[0].samples.length).toBeGreaterThan(0)
  })

  test("combined hot extraction simulates heating before replaying the curve", async () => {
    const target = Math.round((DEV_DEFAULT_PROFILE.wire - 32) / 1.8)
    const { simulator, snapshots } = harness()
    await simulator.start(config, baseConfig)
    expect(snapshots[0].state.phase).toBe("starting")
    await jest.advanceTimersByTimeAsync(20)
    const firstHeating = snapshots.at(-1)!
    expect(firstHeating.state.phase).toBe("heating")
    expect(firstHeating.samples).toEqual([])
    expect(firstHeating.state.machineContext?.targetTemperatureC).toBe(target)
    expect(firstHeating.state.machineContext?.temperatureC).toBeLessThan(target)
    await jest.advanceTimersByTimeAsync(220)
    const heatingTemperatures = snapshots
      .filter((snapshot) => snapshot.state.phase === "heating")
      .map((snapshot) => snapshot.state.machineContext?.temperatureC)
    expect(heatingTemperatures.at(-1)).toBe(target)
    const extracting = snapshots.at(-1)!
    expect(extracting.state.phase).toBe("extracting")
    expect(extracting.state.machineContext?.temperatureC).toBe(target)
    expect(extracting.samples.length).toBeGreaterThan(0)
  })

  test("brew-only simulation skips the heating phase", async () => {
    const brewOnly = { ...config, mode: "onlyExtraction" as const }
    const { simulator, snapshots } = harness()
    await simulator.start(brewOnly, { ...baseConfig, mode: "onlyExtraction" })
    await jest.advanceTimersByTimeAsync(20)
    expect(snapshots.some((snapshot) => snapshot.state.phase === "heating")).toBe(false)
    expect(snapshots.at(-1)?.state.phase).toBe("extracting")
    simulator.stop("manual")
  })

  test("uses a ready machine as context and persists the default recipe once", async () => {
    const current = machine()
    const saveAutomaticProfile = jest.fn()
    const { simulator, snapshots } = harness({
      selectedMachine: () => current,
      device: () => current,
      saveAutomaticProfile,
    })
    await simulator.start(config, baseConfig)
    expect(saveAutomaticProfile).toHaveBeenCalledWith("machine", {
      wire: 158,
      unit: "celsius",
      parameters: { pressure: 8, soaking: 1, standstill: 0, extraction: 200 },
    })
    expect(snapshots[0].state.machineModel).toBe("PCM03SMAX")
    simulator.stop("manual")
  })

  test("a stored or supplied profile takes precedence over the current settings", async () => {
    const stored: ExtractionProfile = {
      wire: 176,
      unit: "celsius",
      parameters: { pressure: 9, soaking: 2, standstill: 1, extraction: 210 },
    }
    const current = machine({ automaticExtractionProfile: stored })
    const saveAutomaticProfile = jest.fn()
    const { simulator, snapshots } = harness({
      selectedMachine: () => current,
      device: () => current,
      saveAutomaticProfile,
    })
    await simulator.start(
      {
        ...config,
        profile: {
          wire: 194,
          unit: "fahrenheit",
          parameters: { pressure: 7, soaking: 0, standstill: 0, extraction: 200 },
        },
      } as StartExtractionRequest,
      baseConfig,
    )
    expect(saveAutomaticProfile).not.toHaveBeenCalled()
    expect(snapshots[0].state.machineContext?.targetTemperatureC).toBe(90)
    simulator.stop("manual")
  })

  test("start failures restore settings and never publish a run", async () => {
    const { simulator, snapshots, restored, automatic } = harness({ isAlive: () => false })
    await expect(simulator.start(config, baseConfig)).rejects.toThrow("deviceUnavailable")
    expect(snapshots).toEqual([])
    expect(automatic.receive).not.toHaveBeenCalled()
    expect(restored).toEqual([1])
  })

  test("manual stop saves the samples seen so far as a completed shot", async () => {
    const { simulator, saved, snapshots } = harness()
    await simulator.start(config, baseConfig)
    await jest.advanceTimersByTimeAsync(20)
    simulator.stop("manual")
    expect(saved).toHaveLength(1)
    expect(saved[0].summary).toMatchObject({
      phase: "completed",
      reason: "manual",
      stopConfirmed: true,
    })
    expect(saved[0].summary.sampleCount).toBe(saved[0].samples.length)
    expect(snapshots.at(-1)?.state.phase).toBe("completed")
  })

  test("background stop marks a fault and keeps sampling data", async () => {
    const { simulator, saved } = harness()
    await simulator.start(config, baseConfig)
    simulator.stop("background")
    expect(saved[0].summary).toMatchObject({
      phase: "fault",
      reason: "background",
      stopConfirmed: false,
    })
    expect(saved[0].samples.length).toBeGreaterThan(0)
  })

  test("storage failures are reported without interrupting playback", async () => {
    const { simulator, host } = harness()
    ;(host.extractionStore!.saveShot as jest.Mock).mockImplementation(() => {
      throw new Error("disk full")
    })
    await simulator.start(config, baseConfig)
    await jest.advanceTimersByTimeAsync(1000)
    expect(host.reportStorageFailure).toHaveBeenCalled()
  })

  test("history cleanup skips missing records and limits the sample source to twelve shots", async () => {
    const summaries = Array.from({ length: 14 }, (_, index) => ({ id: `shot-${index}` }))
    const missing = harness()
    missing.automatic.history.mockResolvedValue(summaries as never)
    missing.automatic.record.mockImplementation(async (id: string) => {
      if (id === "shot-3") throw new Error("missing")
      return undefined
    })
    await missing.simulator.start(config, baseConfig)
    expect(missing.automatic.record).toHaveBeenCalledTimes(12)
    missing.simulator.stop("manual")
  })

  test("dev default is used when no profile or machine context exists", async () => {
    const { simulator, snapshots } = harness()
    await simulator.start(config, baseConfig)
    expect(snapshots[0].state.machineContext?.targetTemperatureC).toBe(
      Math.round((DEV_DEFAULT_PROFILE.wire - 32) / 1.8),
    )
    simulator.stop("manual")
  })
})
