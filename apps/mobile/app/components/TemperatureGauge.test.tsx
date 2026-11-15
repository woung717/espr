import { render } from "@testing-library/react-native"

import { ThemeProvider } from "@/theme/context"

import { TemperatureGauge } from "./TemperatureGauge"

jest.mock("@expo/vector-icons", () => ({ MaterialCommunityIcons: () => null }))

describe("TemperatureGauge", () => {
  test.each([
    [0, 0],
    [48, 48],
    [96, 96],
    [120, 96],
    [-10, 0],
    [null, undefined],
    [Number.NaN, undefined],
  ])("represents %s °C on the bounded 0–96 °C scale", (celsius, expected) => {
    const view = render(
      <ThemeProvider>
        <TemperatureGauge celsius={celsius} label="Current temperature" />
      </ThemeProvider>,
    )
    expect(
      view.getByRole("progressbar", { name: "Current temperature" }).props.accessibilityValue,
    ).toMatchObject({ min: 0, max: 96, now: expected })
  })
})
