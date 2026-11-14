import { NativeExtractionController } from "./NativeExtractionController"
import type { NativeBle } from "../../../modules/device-session/NativeBle"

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
  const started = controller.start({ targetGrams: 36 })
  expect(controller.active).toBe(true)
  accept()
  await started
  expect(controller.active).toBe(true)
  controller.receive(JSON.stringify({ state: { phase: "completed" }, samples: [] }))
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
  await expect(controller.start({})).rejects.toThrow("deviceUnavailable")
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
