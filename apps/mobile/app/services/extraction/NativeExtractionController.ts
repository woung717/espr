import type { ExtractionSample, ExtractionSummary } from "./types"
import type { NativeBle } from "../../../modules/device-session/NativeBle"
import { SessionFailure } from "../devices/SessionFailure"

/** UI adapter only. No sample parsing, prediction, control timers or machine writes run in JS. */
export class NativeExtractionController {
  private reserved = false
  private summary?: ExtractionSummary
  constructor(
    private readonly native: NativeBle,
    private readonly publish: (summary: ExtractionSummary, samples: ExtractionSample[]) => void,
  ) {}
  get active() {
    return this.reserved || (!!this.summary && !["completed", "fault"].includes(this.summary.phase))
  }
  receive(encoded: string) {
    const snapshot = JSON.parse(encoded) as {
      state?: ExtractionSummary
      samples?: ExtractionSample[]
    }
    if (!snapshot.state) return
    this.summary = snapshot.state
    this.reserved = false
    this.publish(snapshot.state, snapshot.samples ?? [])
  }
  forget(id: string) {
    if (this.summary?.id === id && !this.active) this.summary = undefined
  }
  async resume() {
    if (this.native.getExtractionSnapshot) this.receive(await this.native.getExtractionSnapshot())
  }
  async start(config: object | (() => Promise<object>)) {
    if (!this.native.startExtraction) throw new SessionFailure("deviceUnavailable")
    this.reserved = true
    try {
      const prepared = typeof config === "function" ? await config() : config
      await this.native.startExtraction(JSON.stringify(prepared))
    } catch (error) {
      this.reserved = false
      throw error
    }
  }
  async stop(reason = "manual") {
    if (!this.active) return
    if (!this.native.stopExtraction) throw new SessionFailure("stopUnconfirmed")
    await this.native.stopExtraction(reason)
    await this.resume()
  }
}
