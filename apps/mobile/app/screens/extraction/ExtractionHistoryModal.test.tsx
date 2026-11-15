import { Alert } from "react-native"
import { act, fireEvent, render, waitFor } from "@testing-library/react-native"
import { SafeAreaInsetsContext } from "react-native-safe-area-context"

import { exampleExtraction } from "@/services/extraction/exampleExtraction"
import type { ExtractionRecord } from "@/services/extraction/types"
import { ThemeProvider } from "@/theme/context"
import { storage } from "@/utils/storage"

import { ExtractionHistoryModal } from "./ExtractionHistoryModal"
import blackmirrorRecord from "../../../assets/extraction/blackmirror-284832.json"
import type { DeviceSession } from "../../../modules/device-session/types"

jest.mock("@expo/vector-icons", () => ({ Feather: () => null }))
beforeEach(() => {
  storage.delete("espr.extraction.hideExample.v1")
})
afterEach(() => {
  storage.delete("espr.extraction.hideExample.v1")
  jest.restoreAllMocks()
})
function setup(active = false, imported?: ExtractionRecord) {
  const record = imported ?? exampleExtraction()
  if (!imported) record.summary = { ...record.summary, id: "saved-shot", isExample: false }
  const session = {
    getExtractionHistory: jest.fn(async () => [record.summary]),
    getExtractionRecord: jest.fn(async () => record),
    deleteExtractionRecord: jest.fn(async (_id: string) => {}),
    retrainExtractionModels: jest.fn(async () => ({
      trainedShots: 1,
      modelCount: 1,
      excludedShots: 0,
    })),
  }
  const close = jest.fn()
  const view = render(
    <SafeAreaInsetsContext.Provider value={{ top: 0, bottom: 0, left: 0, right: 0 }}>
      <ThemeProvider>
        <ExtractionHistoryModal
          session={session as unknown as DeviceSession}
          korean={false}
          onClose={close}
          extractionActive={active}
        />
      </ThemeProvider>
    </SafeAreaInsetsContext.Provider>,
  )
  return { record, session, view, close }
}
test("imported Blackmirror history preserves the curve and displays unknown settings without inventing them", async () => {
  const { view, session, record } = setup(false, blackmirrorRecord as ExtractionRecord)
  fireEvent.press(await view.findByRole("button", { name: "Blackmirror · #284832" }))
  await view.findByLabelText("Final yield 50.4 g")
  expect(view.getByLabelText("Dose — g")).toBeTruthy()
  expect(view.getByLabelText("Target — g")).toBeTruthy()
  expect(view.getByLabelText("Recorded temperature 93 °C")).toBeTruthy()
  expect(view.getByLabelText("Excluded from learning")).toBeTruthy()
  expect(session.getExtractionRecord).toHaveBeenCalledWith("imported-blackmirror-284832")
  expect(record.samples).toHaveLength(353)
  expect(record.samples.at(-1)).toMatchObject({ elapsedMs: 35300, weightGrams: 50.4 })
  expect(record.summary.stopConfirmed).toBe(false)
})
test("history rebuilds models and reports the number of training records", async () => {
  const { view, session } = setup()
  await waitFor(() => expect(session.getExtractionHistory).toHaveBeenCalled())
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: "Retrain model" }).props.accessibilityState.disabled,
    ).toBe(false),
  )
  fireEvent.press(view.getByRole("button", { name: "Retrain model" }))
  await view.findByText("Model updated · 1 records · 1 models")
  expect(session.retrainExtractionModels).toHaveBeenCalledTimes(1)
  expect(session.getExtractionHistory).toHaveBeenCalledTimes(2)
})
test("detail deletion confirms the selected ID and returns to the refreshed list", async () => {
  const { view, session, record } = setup()
  const alert = jest.spyOn(Alert, "alert")
  const label = `${new Date(record.summary.startedAt).toLocaleString()} · 36.0 g`
  fireEvent.press(await view.findByRole("button", { name: label }))
  await view.findByLabelText("Final yield 36.0 g")
  expect(view.queryByRole("button", { name: "Retrain model" })).toBeNull()
  expect(view.queryByText("Target reached")).toBeNull()
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: "Delete record" }).props.accessibilityState.disabled,
    ).toBe(false),
  )
  fireEvent.press(view.getByRole("button", { name: "Delete record" }))
  expect(session.deleteExtractionRecord).not.toHaveBeenCalled()
  session.getExtractionHistory.mockResolvedValue([])
  await act(async () => {
    alert.mock.calls[0][2]?.find((button) => button.style === "destructive")?.onPress?.()
  })
  await waitFor(() => expect(session.deleteExtractionRecord).toHaveBeenCalledWith("saved-shot"))
  await view.findByRole("button", { name: "Retrain model" })
  expect(view.queryByRole("button", { name: label })).toBeNull()
})
test("detail preserves other completion reasons", async () => {
  const record = exampleExtraction()
  record.summary = { ...record.summary, id: "cancelled-shot", isExample: false, reason: "manual" }
  const { view } = setup(false, record)
  fireEvent.press(
    await view.findByRole("button", {
      name: `${new Date(record.summary.startedAt).toLocaleString()} · 36.0 g`,
    }),
  )
  await view.findByText("Manual stop")
})
test("failed rebuild keeps the modal open and offers an error", async () => {
  const { view, session, close } = setup()
  session.retrainExtractionModels.mockRejectedValueOnce(new Error("storageFailed"))
  await waitFor(() => expect(session.getExtractionHistory).toHaveBeenCalled())
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: "Retrain model" }).props.accessibilityState.disabled,
    ).toBe(false),
  )
  fireEvent.press(view.getByRole("button", { name: "Retrain model" }))
  await view.findByText("Unable to complete the operation. Please try again.")
  expect(close).not.toHaveBeenCalled()
})
test("history mutations are disabled while extraction owns the model", async () => {
  const { view, session, record } = setup(true)
  await waitFor(() => expect(session.getExtractionHistory).toHaveBeenCalled())
  fireEvent.press(view.getByRole("button", { name: "Retrain model" }))
  expect(session.retrainExtractionModels).not.toHaveBeenCalled()
  fireEvent.press(
    await view.findByRole("button", {
      name: `${new Date(record.summary.startedAt).toLocaleString()} · 36.0 g`,
    }),
  )
  await view.findByLabelText("Final yield 36.0 g")
  fireEvent.press(view.getByRole("button", { name: "Delete record" }))
  expect(session.deleteExtractionRecord).not.toHaveBeenCalled()
})
test("deleting the synthetic example hides it without calling native deletion", async () => {
  const { view, session } = setup()
  const alert = jest.spyOn(Alert, "alert")
  fireEvent.press(await view.findByRole("button", { name: "Example extraction" }))
  await view.findByLabelText("Excluded from learning")
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: "Delete record" }).props.accessibilityState.disabled,
    ).toBe(false),
  )
  fireEvent.press(view.getByRole("button", { name: "Delete record" }))
  await act(async () => {
    alert.mock.calls[0][2]?.find((button) => button.style === "destructive")?.onPress?.()
  })
  await view.findByRole("button", { name: "Retrain model" })
  expect(view.queryByRole("button", { name: "Example extraction" })).toBeNull()
  expect(session.deleteExtractionRecord).not.toHaveBeenCalled()
  expect(storage.getBoolean("espr.extraction.hideExample.v1")).toBe(true)
})
