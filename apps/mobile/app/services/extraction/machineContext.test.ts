import { exampleExtraction } from "./exampleExtraction"
import { machineExtractionContext } from "./machineContext"

test("device readback converts target Fahrenheit to Celsius and reports measurement age", () => {
  expect(
    machineExtractionContext(
      {
        temperature: 91,
        receivedAtMs: 100,
        temperatureSettings: { presetWire: 199 } as any,
        workParameters: { pressure: { value: 7 } } as any,
      },
      1100,
    ),
  ).toEqual({
    targetTemperatureC: 93,
    temperatureC: 91,
    pressureSetting: 7,
    temperatureAgeMs: 1000,
  })
  expect(machineExtractionContext(undefined, 1000)).toEqual({
    targetTemperatureC: undefined,
    temperatureC: undefined,
    pressureSetting: undefined,
    temperatureAgeMs: undefined,
  })
})

test("the example is synthetic, complete and excluded from model training", () => {
  const record = exampleExtraction()
  expect(record.summary).toMatchObject({
    isExample: true,
    learningApplied: false,
    phase: "completed",
    doseGrams: 18,
    finalGrams: 36,
  })
  expect(record.samples).toHaveLength(301)
  expect(record.samples.at(-1)?.weightGrams).toBeCloseTo(36)
  expect(record.summary.model.learnedShots).toBe(0)
})
