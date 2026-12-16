import type { WorkParameters } from "@espr/happygo-ble"

import type { DeviceRecord } from "@/services/devices/types"

import { sessionErrorCode, type SessionErrorCode } from "../SessionFailure"

const RESTORE_WRITE_ATTEMPTS = 3
const RESTORE_WAIT_POLL_MS = 1000
// One second per poll; long enough for the 2/4/8-second reconnect schedule to finish.
const RESTORE_WAIT_POLL_LIMIT = 60

type RestoreJob = {
  id: string
  wire: number
  parameters: WorkParameters
  attempts: number
  waitTicks?: number
  kind: "preheat" | "automatic"
  onSuccess: () => void
  onFailure?: () => void
}

export interface TemporarySettingsHost {
  device(id: string): DeviceRecord | undefined
  activeOperation(): DeviceRecord | undefined
  automaticActive(): boolean
  busy(id: string): boolean
  refreshState?(id: string): Promise<void>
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
      // Wait across reconnect/initialization without spending the bounded write
      // attempts; otherwise a normal 2/4/8-second reconnect loses the restore.
      // The poll limit still clears the job instead of locking commands forever.
      this.waitForDevice(job, "deviceUnavailable")
      return
    }
    job.waitTicks = 0
    if (this.host.automaticActive() || this.host.busy(id)) {
      this.schedule(id, RESTORE_WAIT_POLL_MS)
      return
    }
    if (device.operation !== "idle" || this.host.activeOperation()) {
      // A failed preheat can leave operation at checkDevice (or another uncertain
      // state). Read fresh status instead of waiting forever for a lock that has
      // no active poll while the machine is still connected.
      await this.host.refreshState?.(id).catch(() => {})
      this.schedule(id, RESTORE_WAIT_POLL_MS)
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

  private waitForDevice(job: RestoreJob, error: SessionErrorCode) {
    const waitTicks = (job.waitTicks ?? 0) + 1
    if (waitTicks > RESTORE_WAIT_POLL_LIMIT) {
      this.fail(job, error)
      return
    }
    job.waitTicks = waitTicks
    this.jobs.set(job.id, job)
    this.schedule(job.id, RESTORE_WAIT_POLL_MS)
  }

  private retry(job: RestoreJob, error: SessionErrorCode) {
    job.attempts += 1
    if (job.attempts < RESTORE_WRITE_ATTEMPTS) {
      this.jobs.set(job.id, job)
      this.schedule(job.id, RESTORE_WAIT_POLL_MS)
      return
    }
    this.fail(job, error)
  }

  private fail(job: RestoreJob, error: SessionErrorCode) {
    this.jobs.delete(job.id)
    const timer = this.timers.get(job.id)
    if (timer) clearTimeout(timer)
    this.timers.delete(job.id)
    job.onFailure?.()
    this.host.error(error)
  }
}
