import type { WorkParameters } from "@espr/happygo-ble"

import type { DeviceRecord } from "@/services/devices/types"
import { SessionFailure } from "@/services/SessionFailure"

import { TemporarySettingsRestore, type TemporarySettingsHost } from "./TemporarySettingsRestore"

const parameters: WorkParameters = { pressure: 8, soaking: 0, standstill: 0 }
const readyMachine: DeviceRecord = {
  id: "machine-1",
  name: "PCM",
  model: "PCM03",
  category: "machine",
  registered: true,
  state: "ready",
  operation: "idle",
}

function host(overrides: Partial<TemporarySettingsHost> = {}) {
  const writes: { id: string; parameters: WorkParameters; wire: number }[] = []
  const errors: string[] = []
  const host: TemporarySettingsHost = {
    device: () => readyMachine,
    activeOperation: () => undefined,
    automaticActive: () => false,
    busy: () => false,
    write: async (id, value, wire) => {
      writes.push({ id, parameters: value, wire })
    },
    error: (code) => errors.push(code),
    ...overrides,
  }
  return { host, writes, errors }
}

function job(id = "machine-1", kind: "preheat" | "automatic" = "preheat") {
  return {
    id,
    wire: 158,
    parameters,
    attempts: 0,
    kind,
    onSuccess: jest.fn(),
    onFailure: jest.fn(),
  }
}

describe("TemporarySettingsRestore", () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  test("restores the exact wire target and settings once the machine is idle", async () => {
    const { host: h, writes } = host()
    const restore = new TemporarySettingsRestore(h)
    const pending = job()
    restore.register(pending)
    expect(restore.restoring).toBe(true)
    expect(restore.has("machine-1")).toBe(true)
    await restore.run("machine-1")
    expect(writes).toEqual([{ id: "machine-1", parameters, wire: 158 }])
    expect(pending.onSuccess).toHaveBeenCalledTimes(1)
    expect(restore.restoring).toBe(false)
    expect(restore.has("machine-1")).toBe(false)
  })

  test("waits for an active operation and retries after the one-second delay", async () => {
    let active = true
    const { host: h, writes } = host({ activeOperation: () => (active ? readyMachine : undefined) })
    const restore = new TemporarySettingsRestore(h)
    restore.register(job())
    await restore.run("machine-1")
    expect(writes).toEqual([])
    active = false
    await jest.advanceTimersByTimeAsync(1000)
    expect(writes).toEqual([{ id: "machine-1", parameters, wire: 158 }])
  })

  test("retries preheat restores when the machine is not ready yet", async () => {
    let available = false
    const { host: h, writes } = host({ device: () => (available ? readyMachine : undefined) })
    const restore = new TemporarySettingsRestore(h)
    const preheat = job("machine-1", "preheat")
    restore.register(preheat)
    await restore.run("machine-1")
    expect(preheat.attempts).toBe(0)
    expect(restore.restoring).toBe(true)
    available = true
    await jest.advanceTimersByTimeAsync(1000)
    expect(writes).toHaveLength(1)
    expect(preheat.onSuccess).toHaveBeenCalled()
    expect(restore.restoring).toBe(false)
  })

  test("retries automatic restores when the machine is not ready yet", async () => {
    let available = false
    const { host: h, writes } = host({ device: () => (available ? readyMachine : undefined) })
    const restore = new TemporarySettingsRestore(h)
    const automatic = job("machine-1", "automatic")
    restore.register(automatic)
    await restore.run("machine-1")
    expect(automatic.attempts).toBe(0)
    available = true
    await jest.advanceTimersByTimeAsync(1000)
    expect(writes).toHaveLength(1)
    expect(automatic.onSuccess).toHaveBeenCalled()
  })

  test("keeps automatic restore pending across a slow reconnect", async () => {
    const disconnectedMachine: DeviceRecord = {
      ...readyMachine,
      state: "disconnected",
      operation: "checkDevice",
    }
    let available = false
    const {
      host: h,
      writes,
      errors,
    } = host({
      device: () => (available ? readyMachine : disconnectedMachine),
    })
    const restore = new TemporarySettingsRestore(h)
    const automatic = job("machine-1", "automatic")
    restore.register(automatic)
    await restore.run("machine-1")
    // A reconnect takes longer than the old three one-second write attempts.
    await jest.advanceTimersByTimeAsync(8000)
    expect(writes).toEqual([])
    expect(automatic.onFailure).not.toHaveBeenCalled()
    expect(restore.restoring).toBe(true)
    expect(automatic.attempts).toBe(0)
    available = true
    await jest.advanceTimersByTimeAsync(1000)
    expect(writes).toEqual([{ id: "machine-1", parameters, wire: 158 }])
    expect(automatic.onSuccess).toHaveBeenCalledTimes(1)
    expect(errors).toEqual([])
    expect(restore.restoring).toBe(false)
  })

  test("refreshes an uncertain operation state while waiting to restore", async () => {
    const machine: DeviceRecord = { ...readyMachine, operation: "checkDevice" }
    let refreshCalls = 0
    const { host: h, writes } = host({
      device: () => machine,
      refreshState: async () => {
        refreshCalls += 1
        machine.operation = "idle"
      },
    })
    const restore = new TemporarySettingsRestore(h)
    const preheat = job("machine-1", "preheat")
    restore.register(preheat)
    await restore.run("machine-1")
    expect(refreshCalls).toBe(1)
    expect(writes).toEqual([])
    expect(restore.restoring).toBe(true)
    await jest.advanceTimersByTimeAsync(1000)
    expect(writes).toEqual([{ id: "machine-1", parameters, wire: 158 }])
    expect(preheat.onSuccess).toHaveBeenCalledTimes(1)
    expect(restore.restoring).toBe(false)
  })

  test("ignores refresh failures while an operation state is still blocked", async () => {
    const machine: DeviceRecord = { ...readyMachine, operation: "checkDevice" }
    const { host: h, writes } = host({
      device: () => machine,
      refreshState: async () => {
        throw new SessionFailure("timeout")
      },
    })
    const restore = new TemporarySettingsRestore(h)
    restore.register(job("machine-1", "preheat"))
    await expect(restore.run("machine-1")).resolves.toBeUndefined()
    expect(writes).toEqual([])
    machine.operation = "idle"
    await jest.advanceTimersByTimeAsync(1000)
    expect(writes).toHaveLength(1)
  })

  test("gives up waiting when the machine stays unavailable past the bounded window", async () => {
    const disconnectedMachine: DeviceRecord = { ...readyMachine, state: "disconnected" }
    const { host: h, errors } = host({ device: () => disconnectedMachine })
    const restore = new TemporarySettingsRestore(h)
    const automatic = job("machine-1", "automatic")
    restore.register(automatic)
    await restore.run("machine-1")
    await jest.advanceTimersByTimeAsync(59_000)
    expect(automatic.onFailure).not.toHaveBeenCalled()
    await jest.advanceTimersByTimeAsync(1000)
    expect(automatic.onFailure).toHaveBeenCalledTimes(1)
    expect(errors).toEqual(["deviceUnavailable"])
    expect(restore.restoring).toBe(false)
  })

  test("gives up after three failed writes, reports the failure and code", async () => {
    const failure = new SessionFailure("timeout")
    const { host: h, errors } = host({
      write: async () => {
        throw failure
      },
    })
    const restore = new TemporarySettingsRestore(h)
    const pending = job()
    restore.register(pending)
    await restore.run("machine-1")
    expect(pending.attempts).toBe(1)
    await jest.advanceTimersByTimeAsync(1000)
    expect(pending.attempts).toBe(2)
    await jest.advanceTimersByTimeAsync(1000)
    expect(pending.attempts).toBe(3)
    expect(pending.onFailure).toHaveBeenCalledTimes(1)
    expect(errors).toEqual(["timeout"])
    expect(restore.restoring).toBe(false)
  })

  test("schedule is idempotent while a timer is pending and cancel removes the job", async () => {
    const { host: h, writes } = host()
    const restore = new TemporarySettingsRestore(h)
    restore.register(job())
    restore.schedule("machine-1")
    restore.schedule("machine-1")
    await jest.advanceTimersByTimeAsync(250)
    expect(writes).toHaveLength(1)
    restore.register(job())
    restore.schedule("machine-1")
    restore.cancel("machine-1")
    await jest.advanceTimersByTimeAsync(1000)
    expect(writes).toHaveLength(1)
    expect(restore.restoring).toBe(false)
  })

  test("runAll restores every registered machine and clear drops pending work", async () => {
    const { host: h, writes } = host()
    const restore = new TemporarySettingsRestore(h)
    restore.register(job("machine-1"))
    restore.register(job("machine-2"))
    await restore.runAll()
    expect(writes.map((entry) => entry.id)).toEqual(["machine-1", "machine-2"])
    restore.register(job())
    restore.schedule("machine-1")
    restore.clear()
    await jest.advanceTimersByTimeAsync(1000)
    expect(writes).toHaveLength(2)
    expect(restore.restoring).toBe(false)
  })
})
