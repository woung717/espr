import type { DeviceRecord } from "./devices/types"
import { exampleExtraction } from "./extraction/exampleExtraction"
import {
  activeWorkKeepAwakeActive,
  extractionKeepAwakeActive,
  machineKeepAwakeActive,
} from "./keepAwake"

const machine: DeviceRecord = {
  id: "machine",
  name: "Machine",
  model: "PCM03SMAX",
  category: "machine",
  registered: true,
  state: "ready",
}

test("automatic extraction keeps awake across active phases and releases on complete, fault or clear", () => {
  const shot = exampleExtraction().summary
  for (const phase of [
    "measuring",
    "preparing",
    "starting",
    "heating",
    "extracting",
    "stopping",
    "settling",
  ] as const) {
    expect(extractionKeepAwakeActive({ ...shot, phase })).toBe(true)
  }
  for (const phase of ["completed", "fault"] as const) {
    expect(extractionKeepAwakeActive({ ...shot, phase })).toBe(false)
  }
  expect(extractionKeepAwakeActive(undefined)).toBe(false)
})

test("manual machine work keeps awake through start, running, stop, preheat and restore", () => {
  expect(machineKeepAwakeActive([])).toBe(false)
  expect(machineKeepAwakeActive([machine])).toBe(false)
  for (const operation of ["starting", "running", "stopping", "checkDevice"] as const) {
    expect(machineKeepAwakeActive([{ ...machine, operation }])).toBe(true)
  }
  expect(machineKeepAwakeActive([{ ...machine, preheating: true }])).toBe(true)
  expect(machineKeepAwakeActive([{ ...machine, commandPending: true }])).toBe(true)
  expect(
    machineKeepAwakeActive([{ ...machine, operation: "checkDevice", state: "disconnected" }]),
  ).toBe(false)
  expect(machineKeepAwakeActive([{ ...machine, category: "scale" }])).toBe(false)
})

test("keep awake combines automatic extraction and machine operation states", () => {
  expect(activeWorkKeepAwakeActive({ devices: [] })).toBe(false)
  expect(activeWorkKeepAwakeActive({ devices: [{ ...machine, operation: "running" }] })).toBe(true)
  expect(
    activeWorkKeepAwakeActive({
      devices: [machine],
      automaticExtraction: exampleExtraction().summary,
    }),
  ).toBe(false)
  expect(
    activeWorkKeepAwakeActive({
      devices: [],
      automaticExtraction: { ...exampleExtraction().summary, phase: "extracting" },
    }),
  ).toBe(true)
})
