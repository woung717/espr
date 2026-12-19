import { Alert } from "react-native"
import { act, fireEvent, render, waitFor, within } from "@testing-library/react-native"
import { SafeAreaInsetsContext } from "react-native-safe-area-context"

import { exampleExtraction } from "@/services/extraction/exampleExtraction"
import type { ExtractionRecord } from "@/services/extraction/types"
import { ThemeProvider } from "@/theme/context"
import { storage } from "@/utils/storage"

import { ExtractionHistoryModal } from "./ExtractionHistoryModal"
import blackmirrorRecord from "../../../assets/extraction/blackmirror-284832.json"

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
    setExtractionLearningInclusion: jest.fn(async (_id: string, included: boolean) => {
      record.summary = { ...record.summary, includeInRetraining: included }
      return { ...record }
    }),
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
          session={session}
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
  expect(view.queryByRole("switch", { name: "Include in retraining" })).toBeNull()
  expect(view.getByLabelText("Dose — g")).toBeTruthy()
  expect(view.getByLabelText("Target — g")).toBeTruthy()
  expect(view.getByLabelText("Recorded temperature 93 °C")).toBeTruthy()
  expect(view.getByLabelText("Excluded from learning")).toBeTruthy()
  expect(session.getExtractionRecord).toHaveBeenCalledWith("imported-blackmirror-284832")
  expect(record.samples).toHaveLength(353)
  expect(record.samples.at(-1)).toMatchObject({ elapsedMs: 35300, weightGrams: 50.4 })
  expect(record.summary.stopConfirmed).toBe(false)
})
test("record detail shows the extraction temperature without a measured temperature field", async () => {
  const { view, record } = setup()
  fireEvent.press(
    await view.findByRole("button", {
      name: `${new Date(record.summary.startedAt).toLocaleString()} · 36.0 g`,
    }),
  )
  await view.findByLabelText("Final yield 36.0 g")
  const temperaturePressure = view.getByTestId("history-temperature-pressure")
  expect(within(temperaturePressure).getByLabelText("Extraction temperature 93 °C")).toBeTruthy()
  expect(within(temperaturePressure).getByLabelText("Pressure setting 7")).toBeTruthy()
  const extractionMode = view.getByTestId("history-extraction-mode")
  expect(within(extractionMode).getByLabelText("Extraction mode Brew")).toBeTruthy()
  expect(within(extractionMode).queryByLabelText(/Extraction temperature/)).toBeNull()
  expect(view.queryByLabelText(/Measured temperature/)).toBeNull()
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
  await view.findByText("Model updated · 1 records")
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

function savedFailure() {
  const record = exampleExtraction()
  record.summary = {
    ...record.summary,
    id: "saved-failure",
    isExample: false,
    phase: "fault",
    reason: "timeLimit",
    manuallySaved: true,
    learningApplied: false,
  }
  return record
}
function completedShot() {
  const record = exampleExtraction()
  record.summary = {
    ...record.summary,
    id: "completed-shot",
    isExample: false,
    phase: "completed",
    reason: "target",
    stopConfirmed: true,
    learningApplied: true,
    manuallySaved: false,
  }
  return record
}
test("a normal completed shot can be excluded and re-included from retraining", async () => {
  const { view, session, record } = setup(false, completedShot())
  fireEvent.press(
    await view.findByRole("button", {
      name: `${new Date(record.summary.startedAt).toLocaleString()} · 36.0 g`,
    }),
  )
  const toggle = await view.findByRole("switch", { name: "Include in retraining" })
  expect(toggle.props.value).toBe(true)
  expect(view.getByLabelText("Used for learning")).toBeTruthy()
  fireEvent(toggle, "valueChange", false)
  await view.findByText("Will be excluded the next time you retrain.")
  expect(session.setExtractionLearningInclusion).toHaveBeenCalledWith("completed-shot", false)
  expect(view.getByRole("switch").props.value).toBe(false)
  expect(view.getByLabelText("Excluded from learning")).toBeTruthy()
  fireEvent(view.getByRole("switch"), "valueChange", true)
  await view.findByText("Will be included the next time you retrain.")
  expect(session.setExtractionLearningInclusion).toHaveBeenCalledWith("completed-shot", true)
  expect(view.getByRole("switch").props.value).toBe(true)
  expect(view.getByLabelText("Used for learning")).toBeTruthy()
})
test("a saved failure persists its retraining toggle and shows a toast without retraining", async () => {
  const { view, session, record } = setup(false, savedFailure())
  fireEvent.press(
    await view.findByRole("button", {
      name: `${new Date(record.summary.startedAt).toLocaleString()} · 36.0 g`,
    }),
  )
  const toggle = await view.findByRole("switch", { name: "Include in retraining" })
  expect(toggle.props.value).toBe(false)
  fireEvent(toggle, "valueChange", true)
  await view.findByText("Will be included the next time you retrain.")
  expect(session.setExtractionLearningInclusion).toHaveBeenCalledWith("saved-failure", true)
  expect(view.getByRole("switch").props.value).toBe(true)
  expect(view.getByLabelText("In retraining")).toBeTruthy()
  expect(session.retrainExtractionModels).not.toHaveBeenCalled()
  fireEvent(view.getByRole("switch"), "valueChange", false)
  await view.findByText("Will be excluded the next time you retrain.")
  expect(view.getByRole("switch").props.value).toBe(false)
  expect(view.getByLabelText("Excluded from learning")).toBeTruthy()
})
test("a failed toggle save retains the previous selection and reports the error", async () => {
  const { view, session, record } = setup(false, savedFailure())
  session.setExtractionLearningInclusion.mockRejectedValueOnce(new Error("storageFailed"))
  fireEvent.press(
    await view.findByRole("button", {
      name: `${new Date(record.summary.startedAt).toLocaleString()} · 36.0 g`,
    }),
  )
  fireEvent(await view.findByRole("switch"), "valueChange", true)
  await view.findByText("Unable to complete the operation. Please try again.")
  expect(view.getByRole("switch").props.value).toBe(false)
  expect(view.queryByText("Will be included the next time you retrain.")).toBeNull()
})
test("failure inclusion is locked during extraction and corrected titles contain only the date", async () => {
  const failure = savedFailure()
  failure.summary.correction = {
    originalId: failure.summary.id,
    method: "test",
    intervalStartMs: 0,
    intervalEndMs: 0,
    correctedSamples: 0,
  }
  const { view, session, record } = setup(true, failure)
  fireEvent.press(
    await view.findByRole("button", {
      name: `${new Date(record.summary.startedAt).toLocaleString()} · 36.0 g`,
    }),
  )
  const toggle = await view.findByRole("switch")
  expect(toggle.props.disabled).toBe(true)
  fireEvent(toggle, "valueChange", true)
  expect(session.setExtractionLearningInclusion).not.toHaveBeenCalled()
  expect(view.queryByText(/Estimated correction/)).toBeNull()
})
