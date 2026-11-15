import { useState } from "react"
import { View } from "react-native"
import { temperatureRange, type TemperatureUnit } from "@espr/happygo-ble"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { useAppTheme } from "@/theme/context"

import { styles, temperature, type ControlProps } from "./controls"
import { NumberPicker } from "./NumberPicker"
import type { DeviceRecord } from "../../../../modules/device-session/types"

function displayPreheat(preheat: { value: number; unit: TemperatureUnit }, fahrenheit: boolean) {
  const wire = preheat.unit === "fahrenheit" ? preheat.value : Math.round(preheat.value * 1.8 + 32)
  return fahrenheit ? wire : Math.round((wire - 32) / 1.8)
}

export function PreheatSettings({
  device,
  t,
  pending,
  unavailable,
  locked,
  onStart,
}: {
  device: DeviceRecord
  t: ControlProps["t"]
  pending: boolean
  unavailable: boolean | undefined
  locked: boolean
  onStart: (value: number, unit: TemperatureUnit) => void
}) {
  const { colors } = useAppTheme().theme
  const bounds = device.temperatureSettings
  const fahrenheit = device.temperatureUnit === "fahrenheit"
  const unit: TemperatureUnit = fahrenheit ? "fahrenheit" : "celsius"
  const range = bounds ? temperatureRange(bounds.minWire, bounds.maxWire, unit) : null
  const current = bounds ? Math.round(temperature(bounds.presetWire, fahrenheit)) : 0
  const initial = range
    ? device.preheatTemperature
      ? displayPreheat(device.preheatTemperature, fahrenheit)
      : range.max
    : 0
  const [target, setTarget] = useState(() =>
    range ? Math.min(range.max, Math.max(range.min, initial)) : 0,
  )
  if (!range) return null
  const value = Math.min(range.max, Math.max(range.min, target))
  return (
    <View style={styles.column}>
      <Text text={t.preheatHint} style={{ color: colors.textDim }} />
      <Text
        text={`${t.temperature}: ${current} °${fahrenheit ? "F" : "C"}`}
        style={{ color: colors.textDim }}
      />
      <NumberPicker
        label={t.preheatTemperature}
        value={value}
        min={range.min}
        max={range.max}
        unit={`°${fahrenheit ? "F" : "C"}`}
        decreaseLabel={t.decrease}
        increaseLabel={t.increase}
        disabled={pending || unavailable || locked}
        onChange={setTarget}
      />
      <Button
        preset="filled"
        text={t.startPreheat}
        disabled={pending || unavailable || locked}
        onPress={() => onStart(value, unit)}
      />
    </View>
  )
}
