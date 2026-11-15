import { shouldDismissSheet } from "./SwipeDownSheet"

test("a sheet closes on a long downward drag or a fast flick", () => {
  expect(shouldDismissSheet(40, 0.2)).toBe(false)
  expect(shouldDismissSheet(97, 0.2)).toBe(true)
  expect(shouldDismissSheet(20, 0.9)).toBe(true)
  expect(shouldDismissSheet(20, -0.5)).toBe(false)
})
