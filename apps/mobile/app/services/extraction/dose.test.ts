import { stepDose } from "./dose"

describe("stepDose", () => {
  test("moves between neighbouring 0.5 steps from an on-grid value", () => {
    expect(stepDose("18.0", 0.5)).toBe("18.5")
    expect(stepDose("18.5", 0.5)).toBe("19.0")
    expect(stepDose("18.5", -0.5)).toBe("18.0")
    expect(stepDose("18.0", -0.5)).toBe("17.5")
  })

  test("snaps an off-grid value to the next step instead of offsetting it", () => {
    expect(stepDose("18.3", 0.5)).toBe("18.5")
    expect(stepDose("18.3", -0.5)).toBe("18.0")
    expect(stepDose("18.4", 0.5)).toBe("18.5")
    expect(stepDose("18.4", -0.5)).toBe("18.0")
    expect(stepDose("18.6", 0.5)).toBe("19.0")
    expect(stepDose("18.6", -0.5)).toBe("18.5")
  })

  test("clamps at the dose bounds", () => {
    expect(stepDose("40.0", 0.5)).toBe("40.0")
    expect(stepDose("39.9", 0.5)).toBe("40.0")
    expect(stepDose("1.0", -0.5)).toBe("1.0")
    expect(stepDose("1.3", -0.5)).toBe("1.0")
  })

  test("falls back from an empty or invalid value", () => {
    expect(stepDose("", 0.5)).toBe("1.0")
    expect(stepDose("abc", 0.5)).toBe("1.5")
    expect(stepDose("abc", -0.5)).toBe("1.0")
  })
})
