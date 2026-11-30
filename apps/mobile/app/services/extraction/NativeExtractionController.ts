import { shouldRetainExtraction } from "./extractionTimeline"
import {
  isExtractionRecord,
  isExtractionSummaryList,
  isModelRebuildResult,
  isNativeExtractionSnapshot,
  parseNativeJson,
  tryParseNativeJson,
  type NativeExtractionSnapshot,
} from "./nativeJson"
import type {
  ExtractionRecord,
  ExtractionSample,
  ExtractionStore,
  ExtractionSummary,
  ModelRebuildResult,
  NativeExtractionStart,
  PredictionModel,
} from "./types"
import type {
  NativeBle,
  NativeExtractionStopReason,
} from "../../../modules/device-session/NativeBle"
import { SessionFailure } from "../SessionFailure"

/** UI adapter only. No sample parsing, prediction, control timers or machine writes run in JS. */
export class NativeExtractionController {
  private reserved = false
  private summary?: ExtractionSummary
  constructor(
    private readonly native: NativeBle,
    private readonly publish: (summary: ExtractionSummary, samples: ExtractionSample[]) => void,
    private readonly store?: ExtractionStore,
  ) {}
  get active() {
    return this.reserved || (!!this.summary && !["completed", "fault"].includes(this.summary.phase))
  }
  /** Returns false when a native snapshot is malformed; event callbacks must never throw. */
  receive(encoded: string): boolean {
    const snapshot: NativeExtractionSnapshot | undefined = tryParseNativeJson(
      encoded,
      isNativeExtractionSnapshot,
    )
    if (!snapshot) return false
    if (snapshot.state == null) return true
    this.summary = snapshot.state
    this.reserved = false
    this.publish(snapshot.state, snapshot.samples ?? [])
    return true
  }
  async history(): Promise<ExtractionSummary[]> {
    const saved = this.store?.listShots() ?? []
    const native = this.native.getExtractionHistory
      ? parseNativeJson(await this.native.getExtractionHistory(), isExtractionSummaryList)
      : []
    return [...new Map([...saved, ...native].map((shot) => [shot.id, shot])).values()]
      .filter(shouldRetainExtraction)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  }
  async record(id: string): Promise<ExtractionRecord | undefined> {
    const native = await this.native.getExtractionRecord?.(id)
    return native ? parseNativeJson(native, isExtractionRecord) : this.store?.loadShot(id)
  }
  async setLearningInclusion(id: string, included: boolean): Promise<ExtractionRecord> {
    if (this.active) throw new SessionFailure("operationActive")
    if (!this.native.setExtractionLearningInclusion) throw new SessionFailure("deviceUnavailable")
    return parseNativeJson(
      await this.native.setExtractionLearningInclusion(id, included),
      isExtractionRecord,
    )
  }
  async saveFailed(id: string) {
    if (this.active) throw new SessionFailure("operationActive")
    if (!this.native.saveFailedExtractionRecord) throw new SessionFailure("deviceUnavailable")
    await this.native.saveFailedExtractionRecord(id)
  }
  async delete(id: string) {
    if (this.active) throw new SessionFailure("operationActive")
    if (!this.native.deleteExtractionRecord) throw new SessionFailure("deviceUnavailable")
    const seeds: Record<string, PredictionModel> = {}
    for (const shot of this.store?.listShots() ?? []) {
      const model = this.store?.loadModel(shot.modelKey)
      if (model) seeds[shot.modelKey] = model
    }
    await this.native.deleteExtractionRecord(id, JSON.stringify(seeds))
    this.store?.deleteShot(id)
    this.forget(id)
  }
  async retrain(): Promise<ModelRebuildResult> {
    if (this.active) throw new SessionFailure("operationActive")
    if (!this.native.retrainExtractionModels) throw new SessionFailure("deviceUnavailable")
    const legacy = (this.store?.listShots() ?? [])
      .map((shot) => this.store?.loadShot(shot.id))
      .filter(Boolean)
    return parseNativeJson(
      await this.native.retrainExtractionModels(JSON.stringify(legacy)),
      isModelRebuildResult,
    )
  }
  forget(id: string) {
    if (this.summary?.id === id && !this.active) this.summary = undefined
  }
  async resume() {
    if (!this.native.getExtractionSnapshot) return
    if (!this.receive(await this.native.getExtractionSnapshot()))
      throw new SessionFailure("invalidData")
  }
  async start(prepare: () => Promise<NativeExtractionStart>): Promise<void> {
    if (!this.native.startExtraction) throw new SessionFailure("deviceUnavailable")
    this.reserved = true
    try {
      const config = await prepare()
      await this.native.startExtraction(JSON.stringify(config))
    } catch (error) {
      this.reserved = false
      throw error
    }
  }
  async stop(reason: NativeExtractionStopReason = "manual"): Promise<void> {
    if (!this.active) return
    if (!this.native.stopExtraction) throw new SessionFailure("stopUnconfirmed")
    await this.native.stopExtraction(reason)
    await this.resume()
  }
}
