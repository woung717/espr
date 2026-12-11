import type { WorkParameters } from "@espr/happygo-ble"

import type { DeviceRecord } from "@/services/devices/types"

import { sessionErrorCode, type SessionErrorCode } from "../SessionFailure"

type RestoreJob = {
  id: string
  wire: number
  parameters: WorkParameters
  attempts: number
  kind: "preheat" | "automatic"
  onSuccess: () => void
  onFailure?: () => void
}

export interface TemporarySettingsHost {
  device(id: string): DeviceRecord | undefined
  activeOperation(): DeviceRecord | undefined
  automaticActive(): boolean
  busy(id: string): boolean
  write(id: string, parameters: WorkParameters, wire: number): Promise<void>
  error(code: SessionErrorCode): void
}

/**
 * One backup/reapply/retry lifecycle shared by preheat and automatic extraction.
 * Jobs restore the exact Fahrenheit wire target and work settings they replaced.
 */
export class TemporarySettingsRestore {
  private readonly jobs = new Map<string, RestoreJob>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()

  constructor(private readonly host: TemporarySettingsHost) {}

  get restoring() {
    return this.jobs.size > 0
  }

  has(id: string) {
    return this.jobs.has(id)
  }

  register(job: RestoreJob) {
    this.jobs.set(job.id, job)
  }

  schedule(id: string, delay = 250) {
    const job = this.jobs.get(id)
    if (!job || this.timers.has(id)) return
    const timer = setTimeout(() => {
      this.timers.delete(id)
      void this.run(id)
    }, delay)
    this.timers.set(id, timer)
  }

  async run(id: string) {
    const job = this.jobs.get(id)
    if (!job) return
    const device = this.host.device(id)
    if (!device || device.state !== "ready") {
      // Both kinds retry on a timer and fail bounded: leaving a preheat job
      // registered forever made every later command reject as operationActive
      // without touching the link again, even after a successful reconnect.
      this.retry(job, "deviceUnavailable")
      return
    }
    if (
      device.operation !== "idle" ||
      this.host.activeOperation() ||
      this.host.automaticActive() ||
      this.host.busy(id)
    ) {
      this.schedule(id, 1000)
      return
    }
    this.jobs.delete(id)
    const timer = this.timers.get(id)
    if (timer) clearTimeout(timer)
    this.timers.delete(id)
    try {
      await this.host.write(id, job.parameters, job.wire)
      job.onSuccess()
    } catch (error) {
      this.retry(job, sessionErrorCode(error))
    }
  }

  async runAll() {
    await Promise.all([...this.jobs.keys()].map((id) => this.run(id)))
  }

  cancel(id: string) {
    const timer = this.timers.get(id)
    if (timer) clearTimeout(timer)
    this.timers.delete(id)
    this.jobs.delete(id)
  }

  clear() {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.jobs.clear()
  }

  private retry(job: RestoreJob, error: SessionErrorCode) {
    job.attempts += 1
    if (job.attempts < 3) {
      this.jobs.set(job.id, job)
      this.schedule(job.id, 1000)
      return
    }
    this.jobs.delete(job.id)
    job.onFailure?.()
    this.host.error(error)
  }
}
