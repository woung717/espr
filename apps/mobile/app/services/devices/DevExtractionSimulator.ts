import { temperatureFromWire } from "@espr/happygo-ble"

import type { DeviceRecord } from "@/services/devices/types"

import { createSyntheticExtraction, DEV_DEFAULT_PROFILE } from "../extraction/devSimulation"
import type { NativeExtractionController } from "../extraction/NativeExtractionController"
import { modelKey } from "../extraction/types"
import type {
  ExtractionProfile,
  ExtractionRecord,
  ExtractionSample,
  ExtractionStore,
  ExtractionSummary,
  StartExtractionRequest,
} from "../extraction/types"
import { SessionFailure } from "../SessionFailure"
import { profileFromCurrent } from "./deviceProfile"

/** Dev-only combined heating lead-in before the recorded extraction replay starts. */
const HEATING_STEP_MS = 100
const HEATING_MS = 10_000

type DevHeating = {
  elapsedMs: number
  durationMs: number
  startTemperatureC: number
  targetTemperatureC: number
}

type DevSimulation = {
  token: number
  timer?: ReturnType<typeof setTimeout>
  record?: ExtractionRecord
  samples: ExtractionSample[]
  index: number
  summary: ExtractionSummary
  published?: boolean
  heating?: DevHeating
}

/** Everything the synthetic dev run needs from the session that hosts it. */
export interface DevExtractionHost {
  readonly automatic: NativeExtractionController
  readonly extractionStore?: ExtractionStore
  readonly devSimulationSpeed?: number
  isAlive(): boolean
  awaitBackgroundReads(): Promise<void>
  selectedMachine(): DeviceRecord | undefined
  device(id: string): DeviceRecord | undefined
  saveAutomaticProfile(id: string, profile: ExtractionProfile): void
  restoreAutomaticSettings(): Promise<void>
  reportStorageFailure(): void
}

/** Play a synthetic extraction on dev builds without writing to real hardware. */
export class DevExtractionSimulator {
  private run?: DevSimulation
  private sequence = 0

  constructor(private readonly host: DevExtractionHost) {}

  get active() {
    return this.run != null
  }

  async start(config: StartExtractionRequest, baseConfig: Omit<StartExtractionRequest, "profile">) {
    const machine = this.host.selectedMachine()
    const token = ++this.sequence
    const run: DevSimulation = {
      token,
      index: 0,
      samples: [],
      summary: {
        ...baseConfig,
        machineModel: machine?.model ?? "PCM03SMAX",
        scaleModel: "BASIC3",
        id: `${Date.now()}-dev-pending`,
        startedAt: new Date().toISOString(),
        phase: "starting",
        durationMs: 0,
        weightGrams: 0,
        controlFlow: null,
        predictedFinalGrams: null,
        stopConfirmed: false,
        model: { version: 9, coefficients: [], covariance: [], learnedShots: 0 },
        modelKey: "",
        learningApplied: false,
        sampleCount: 0,
      },
    }
    this.run = run
    try {
      await this.host.awaitBackgroundReads()
      if (!this.host.isAlive()) throw new SessionFailure("deviceUnavailable")
      // Dev playback never writes or operates a machine. A connected machine only
      // supplies the last-known/default context if no profile was supplied.
      const current =
        machine && machine.state === "ready" ? (this.host.device(machine.id) ?? machine) : undefined
      const stored =
        machine?.automaticExtractionProfile ?? machine?.lastKnown?.automaticExtractionProfile
      let recipe = config.profile ?? stored
      if (!recipe && current?.temperatureSettings && current.workParameters)
        recipe = profileFromCurrent(current)
      recipe ??= DEV_DEFAULT_PROFILE
      if (machine && !stored) this.host.saveAutomaticProfile(machine.id, recipe)
      const targetTemperatureC = temperatureFromWire(recipe.wire, "celsius")
      const measured = current?.temperature
      const startTemperatureC =
        measured != null && Number.isFinite(measured)
          ? measured
          : baseConfig.mode === "hotExtraction"
            ? Math.max(20, targetTemperatureC - 25)
            : targetTemperatureC
      const machineContext = {
        targetTemperatureC,
        temperatureC: startTemperatureC,
        pressureSetting: recipe.parameters.pressure,
        temperatureAgeMs: 0,
      }
      const preinfusion = {
        enabled: recipe.parameters.soaking > 0,
        timeSeconds: recipe.parameters.soaking,
        waitSeconds: recipe.parameters.standstill,
      }
      const actual = {
        ...baseConfig,
        machineId: machine?.id ?? (config.machineId || "dev-machine"),
        machineModel: machine?.model ?? "PCM03SMAX",
        scaleId: config.scaleId || "dev-simulation",
        scaleModel: "BASIC3",
        machineFirmware: machine?.firmware ?? "dev-simulation",
        scaleFirmware: "dev-simulation",
        sensor: undefined,
        machineContext,
        preinfusion,
      }
      const key = modelKey(actual)
      const summary: ExtractionSummary = {
        ...actual,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        startedAt: new Date().toISOString(),
        phase: "starting",
        durationMs: 0,
        weightGrams: 0,
        controlFlow: null,
        predictedFinalGrams: null,
        stopConfirmed: false,
        model: this.host.extractionStore?.loadModel(key) ?? {
          version: 9,
          coefficients: [],
          covariance: [],
          learnedShots: 0,
        },
        modelKey: key,
        learningApplied: false,
        sampleCount: 0,
      }
      run.summary = summary
      this.host.automatic.receive(JSON.stringify({ state: summary, samples: [] }))
      run.published = true
      const history = await this.historyRecords().catch(() => [])
      if (this.run?.token !== run.token || !this.host.isAlive()) return
      const record = createSyntheticExtraction({
        config: actual,
        machineContext: actual.machineContext,
        preinfusion: actual.preinfusion,
        model: summary.model,
        modelKey: key,
        history,
      })
      run.record = record
      run.samples = record.samples
      run.summary = record.summary
      run.index = 0
      run.heating =
        actual.mode === "hotExtraction"
          ? {
              elapsedMs: 0,
              durationMs: HEATING_MS,
              startTemperatureC,
              targetTemperatureC,
            }
          : undefined
      this.schedule(run, 0)
    } catch (error) {
      if (this.run?.token === run.token) {
        if (run.published)
          this.host.automatic.receive(
            JSON.stringify({
              state: {
                ...run.summary,
                phase: "fault",
                reason: "startFailed",
                stopConfirmed: false,
                durationMs: 0,
                weightGrams: 0,
                sampleCount: 0,
              },
              samples: [],
            }),
          )
        this.run = undefined
      }
      await this.host.restoreAutomaticSettings().catch(() => {})
      throw error
    }
  }

  stop(reason: "manual" | "background" | "connectionLost") {
    const run = this.run
    if (!run) return
    if (run.timer) clearTimeout(run.timer)
    this.run = undefined
    this.sequence += 1
    if (!run.record) {
      if (run.published)
        this.host.automatic.receive(
          JSON.stringify({
            state: {
              ...run.summary,
              phase: reason === "manual" ? "completed" : "fault",
              reason,
              stopConfirmed: reason === "manual",
              sampleCount: 0,
            },
            samples: [],
          }),
        )
      return
    }
    const samples = run.record.samples.slice(0, Math.max(1, run.index))
    const last = samples[samples.length - 1]
    const summary: ExtractionSummary = {
      ...run.record.summary,
      phase: reason === "manual" ? "completed" : "fault",
      reason,
      durationMs: last.elapsedMs,
      weightGrams: last.weightGrams,
      finalGrams: last.weightGrams,
      errorGrams: last.weightGrams - (run.record.summary.targetGrams ?? 0),
      controlFlow: last.controlFlow,
      canonicalFlow: last.canonicalFlow,
      predictedFinalGrams: last.predictedFinalGrams,
      stopConfirmed: reason === "manual",
      stopElapsedMs: last.elapsedMs,
      stopWeightGrams: last.weightGrams,
      stopFlow: Math.max(0, last.reportedFlow ?? 0),
      sampleCount: samples.length,
      learningApplied: false,
    }
    const record = { ...run.record, summary, samples }
    this.save(record)
    this.host.automatic.receive(JSON.stringify({ state: summary, samples }))
  }

  private async historyRecords() {
    const records: ExtractionRecord[] = []
    for (const summary of (await this.host.automatic.history()).slice(0, 12)) {
      const record = await this.host.automatic.record(summary.id).catch(() => undefined)
      if (record?.samples.length) records.push(record)
    }
    return records
  }

  private get interval() {
    const speed = Math.min(50, Math.max(1, this.host.devSimulationSpeed ?? 4))
    return Math.max(1, Math.round(100 / speed))
  }

  private schedule(run: DevSimulation, delay = this.interval) {
    if (this.run !== run) return
    run.timer = setTimeout(() => this.tick(run), delay)
  }

  private tick(run: DevSimulation) {
    if (this.run !== run || !run.record) return
    run.timer = undefined
    const record = run.record
    if (run.heating) {
      const heating = run.heating
      heating.elapsedMs = Math.min(heating.durationMs, heating.elapsedMs + HEATING_STEP_MS)
      const progress = heating.elapsedMs / heating.durationMs
      const eased = progress * progress * (3 - 2 * progress)
      const temperatureC = Math.round(
        heating.startTemperatureC +
          (heating.targetTemperatureC - heating.startTemperatureC) * eased,
      )
      this.publishHeating(run, temperatureC)
      if (heating.elapsedMs >= heating.durationMs) this.finishHeating(run)
      this.schedule(run)
      return
    }
    if (run.index >= record.samples.length) {
      this.run = undefined
      this.save(record)
      this.host.automatic.receive(
        JSON.stringify({ state: record.summary, samples: record.samples }),
      )
      return
    }
    const sample = record.samples[run.index]
    const live: ExtractionSummary = {
      ...record.summary,
      phase: "extracting",
      durationMs: sample.elapsedMs,
      weightGrams: sample.weightGrams,
      controlFlow: sample.controlFlow,
      canonicalFlow: sample.canonicalFlow,
      predictedFinalGrams: sample.predictedFinalGrams,
      stopConfirmed: false,
      finalGrams: undefined,
      errorGrams: undefined,
      stopElapsedMs: undefined,
      stopWeightGrams: undefined,
      stopFlow: undefined,
      sampleCount: run.index + 1,
    }
    this.host.automatic.receive(
      JSON.stringify({ state: live, samples: record.samples.slice(0, run.index + 1) }),
    )
    run.index += 1
    this.schedule(run)
  }

  private publishHeating(run: DevSimulation, temperatureC: number) {
    const record = run.record
    if (!record) return
    const live: ExtractionSummary = {
      ...record.summary,
      phase: "heating",
      reason: undefined,
      durationMs: 0,
      weightGrams: 0,
      controlFlow: null,
      predictedFinalGrams: null,
      stopConfirmed: false,
      finalGrams: undefined,
      errorGrams: undefined,
      stopElapsedMs: undefined,
      stopWeightGrams: undefined,
      stopFlow: undefined,
      sampleCount: 0,
      machineContext: {
        ...record.summary.machineContext,
        temperatureC,
        temperatureAgeMs: 0,
      },
    }
    this.host.automatic.receive(JSON.stringify({ state: live, samples: [] }))
  }

  /** Reaching the target ends heating; the replayed samples then carry the warmed context. */
  private finishHeating(run: DevSimulation) {
    const heating = run.heating
    const record = run.record
    if (!heating || !record) return
    const machineContext = {
      ...record.summary.machineContext,
      temperatureC: heating.targetTemperatureC,
      temperatureAgeMs: 0,
    }
    record.summary.machineContext = machineContext
    for (const sample of record.samples) sample.machineContext = machineContext
    run.heating = undefined
  }

  private save(record: ExtractionRecord) {
    try {
      this.host.extractionStore?.saveShot?.(record)
    } catch {
      this.host.reportStorageFailure()
    }
  }
}
