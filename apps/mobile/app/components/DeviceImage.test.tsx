import { Image, StyleSheet } from "react-native"
import { render } from "@testing-library/react-native"

import type { DeviceModel } from "@/services/devices/types"
import { ThemeProvider } from "@/theme/context"

import { DeviceImage } from "./DeviceImage"

const models: DeviceModel[] = [
  "PCM03",
  "PCM03S",
  "PCM03SPRO",
  "PCM03SMAX",
  "PCM03SMAXP",
  "OLD_DOUBLE",
  "DOT",
  "BASIC3",
  "ESPRO",
  "BOOKOO_THEMIS_ULTRA",
  "BOOKOO_THEMIS_MINI",
  "FELICITA_ARC",
  "FELICITA_PARALLEL",
  "FELICITA_INCLINE",
]

function show(model: DeviceModel, size?: number) {
  return render(
    <ThemeProvider>
      <DeviceImage model={model} size={size} />
    </ThemeProvider>,
  )
}

describe("DeviceImage", () => {
  test("renders decorative artwork for every catalog model", () => {
    for (const model of models) {
      const view = show(model)
      const image = view.UNSAFE_getByType(Image)
      expect(image.props.accessible).toBe(false)
      expect(image.props.source).toBeTruthy()
      view.unmount()
    }
  })

  test("honors the requested frame size", () => {
    const view = show("DOT", 40)
    const style = StyleSheet.flatten(view.toJSON()?.props.style)
    expect(style).toMatchObject({ width: 40, height: 40 })
  })
})
