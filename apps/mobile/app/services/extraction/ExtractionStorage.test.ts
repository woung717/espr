import { exampleExtraction } from "./exampleExtraction"
import { ExtractionStorage } from "./ExtractionStorage"

function setup() {
  const values = new Map<string, string>()
  const storage = new ExtractionStorage({
    getString: (key) => values.get(key),
    delete: (key) => {
      values.delete(key)
    },
    set: (key, value) => {
      values.set(key, value)
    },
  })
  return { values, storage }
}
test("legacy records and models stay readable after removing the JS controller", () => {
  const { values, storage } = setup()
  const record = exampleExtraction()
  values.set("espr.extraction.index.v1", JSON.stringify([record.summary.id]))
  values.set(`espr.extraction.shot.v1.${record.summary.id}`, JSON.stringify(record))
  values.set(
    `espr.extraction.model.v1.${record.summary.modelKey}`,
    JSON.stringify(record.summary.model),
  )
  expect(storage.listShots()).toEqual([record.summary])
  expect(storage.loadShot(record.summary.id)).toEqual(record)
  expect(storage.loadModel(record.summary.modelKey)).toEqual(record.summary.model)
  storage.recoverInterrupted()
  expect(storage.loadShot(record.summary.id)).toEqual(record)
})
test("legacy interruption recovery preserves data and skips a summary whose record is missing", () => {
  const { values, storage } = setup()
  const record = exampleExtraction()
  record.summary.phase = "extracting"
  values.set("espr.extraction.index.v1", JSON.stringify(["missing", record.summary.id]))
  values.set(
    "espr.extraction.summary.v1.missing",
    JSON.stringify({ ...record.summary, id: "missing" }),
  )
  values.set(`espr.extraction.shot.v1.${record.summary.id}`, JSON.stringify(record))
  storage.recoverInterrupted()
  const recovered = storage.loadShot(record.summary.id)!
  expect(recovered.summary).toMatchObject({
    phase: "fault",
    reason: "interrupted",
    learningApplied: false,
  })
  expect(recovered.samples).toEqual(record.samples)
  expect(recovered.events.at(-1)?.type).toBe("processRestarted:physicalOutcomeUnknown")
})

test("deleting a legacy record removes its index and data but preserves its model", () => {
  const { values, storage } = setup()
  const record = exampleExtraction()
  values.set("espr.extraction.index.v1", JSON.stringify([record.summary.id]))
  values.set(`espr.extraction.shot.v1.${record.summary.id}`, JSON.stringify(record))
  values.set(`espr.extraction.summary.v1.${record.summary.id}`, JSON.stringify(record.summary))
  values.set(
    `espr.extraction.model.v1.${record.summary.modelKey}`,
    JSON.stringify(record.summary.model),
  )
  storage.deleteShot(record.summary.id)
  expect(storage.listShots()).toEqual([])
  expect(storage.loadShot(record.summary.id)).toBeUndefined()
  expect(values.has(`espr.extraction.shot.v1.${record.summary.id}`)).toBe(false)
  expect(storage.loadModel(record.summary.modelKey)).toEqual(record.summary.model)
})
