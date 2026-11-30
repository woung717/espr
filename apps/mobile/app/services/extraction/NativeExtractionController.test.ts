import { NativeExtractionController } from "./NativeExtractionController"
import type { NativeExtractionStart } from "./types"
import type { NativeBle } from "../../../modules/device-session/NativeBle"

function startPayload(overrides: Partial<NativeExtractionStart> = {}): NativeExtractionStart {
  return {
    machineId: "machine",
    scaleId: "scale",
    machineModel: "PCM03",
    scaleModel: "BASIC3",
    mode: "hotExtraction",
    doseGrams: 18,
    targetGrams: 36,
    id: "shot-1",
    startedAt: new Date(0).toISOString(),
    machineToken: "machine-token",
    scaleToken: "scale-token",
    unit: "g",
    modelKey: "model-key",
    ...overrides,
  }
}

test("native preparation reserves control before the first UI snapshot", async () => {
  let accept!: () => void
  const native = {
    startExtraction: jest.fn(
      () =>
        new Promise<void>((resolve) => {
          accept = resolve
        }),
    ),
  } as unknown as NativeBle
  const publish = jest.fn()
  const controller = new NativeExtractionController(native, publish)
  const started = controller.start(async () => startPayload())
  expect(controller.active).toBe(true)
  await Promise.resolve()
  await Promise.resolve()
  accept()
  await started
  expect(controller.active).toBe(true)
  controller.receive(
    JSON.stringify({
      state: { id: "shot-1", phase: "completed", startedAt: new Date(0).toISOString() },
      samples: [],
    }),
  )
  expect(controller.active).toBe(false)
  expect(publish).toHaveBeenCalledTimes(1)
})

test("a rejected native start releases the reservation and never falls back to JS", async () => {
  const native = {
    startExtraction: jest.fn(async () => {
      throw new Error("deviceUnavailable")
    }),
  } as unknown as NativeBle
  const controller = new NativeExtractionController(native, jest.fn())
  await expect(controller.start(async () => startPayload())).rejects.toThrow("deviceUnavailable")
  expect(controller.active).toBe(false)
})

test("failed preparation releases the reservation without dispatching a native start", async () => {
  const native = { startExtraction: jest.fn(async () => {}) } as unknown as NativeBle
  const controller = new NativeExtractionController(native, jest.fn())
  await expect(
    controller.start(async () => {
      throw new Error("query failed")
    }),
  ).rejects.toThrow("query failed")
  expect(controller.active).toBe(false)
  expect(native.startExtraction).not.toHaveBeenCalled()
})

test("malformed native snapshots are ignored instead of escaping the event callback", async () => {
  const publish = jest.fn()
  const controller = new NativeExtractionController({} as NativeBle, publish)
  expect(controller.receive("{not-json")).toBe(false)
  expect(controller.receive(JSON.stringify({ state: { phase: "completed" } }))).toBe(false)
  expect(controller.receive(JSON.stringify({ samples: [] }))).toBe(true)
  expect(publish).not.toHaveBeenCalled()
})
