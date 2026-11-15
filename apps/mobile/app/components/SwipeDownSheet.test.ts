import { sheetBlurProgress, sheetDismissDistance, shouldDismissSheet } from "./SwipeDownSheet"

test("a sheet closes on a long downward drag or a fast downward flick", () => {
  expect(shouldDismissSheet(40, 0.2)).toBe(false)
  expect(shouldDismissSheet(97, 0.2)).toBe(true)
  expect(shouldDismissSheet(20, 0.9)).toBe(true)
  expect(shouldDismissSheet(40, 0.5)).toBe(true)
})

test("an upward release keeps the sheet open even when it is still displaced", () => {
  expect(shouldDismissSheet(140, -0.1)).toBe(false)
  expect(shouldDismissSheet(140, -1.2)).toBe(false)
  expect(shouldDismissSheet(20, -0.5)).toBe(false)
})

test("a sheet that has returned to its open position never dismisses", () => {
  expect(shouldDismissSheet(0, 1.4)).toBe(false)
  expect(shouldDismissSheet(-12, 1.4)).toBe(false)
})

test("the dismiss distance follows the panel height", () => {
  expect(sheetDismissDistance(0)).toBe(96)
  expect(sheetDismissDistance(320)).toBe(80)
  expect(sheetDismissDistance(1000)).toBe(160)
  expect(sheetDismissDistance(120)).toBe(56)
})

test("the backdrop blur fades as the panel slides down", () => {
  expect(sheetBlurProgress(0, 400)).toBe(1)
  expect(sheetBlurProgress(100, 400)).toBe(0.75)
  expect(sheetBlurProgress(400, 400)).toBe(0)
  expect(sheetBlurProgress(900, 400)).toBe(0)
  expect(sheetBlurProgress(-20, 400)).toBe(1)
  expect(sheetBlurProgress(0, 0)).toBe(1)
})
