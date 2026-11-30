import { initializeDeviceSession } from "./deviceSession"

test("interrupted extraction recovery runs once per launch and tolerates storage faults", () => {
  const recoverInterrupted = jest.fn(() => {
    throw new Error("disk unavailable")
  })
  initializeDeviceSession({ recoverInterrupted })
  initializeDeviceSession({ recoverInterrupted })
  expect(recoverInterrupted).toHaveBeenCalledTimes(1)
})
