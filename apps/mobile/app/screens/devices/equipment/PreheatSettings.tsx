import { useState } from "react"
import { View } from "react-native"
import {
  temperatureFromWire,
  temperatureRange,
  temperatureToWire,
  type TemperatureUnit,
} from "@espr/happygo-ble"

import { Button } from "@/components/Button"
import { controlStyles } from "@/components/FormControls"
import { NumberPicker } from "@/components/NumberPicker"
import { Text } from "@/components/Text"
import type { DeviceRecord } from "@/services/devices/types"
import { useAppTheme } from "@/theme/context"

import type { ControlProps } from "./ControlParts"

function displayPreheat(preheat: { value: number; unit: TemperatureUnit }, fahrenheit: boolean) {
  const wire = temperatureToWire(preheat.value, preheat.unit)
  return temperatureFromWire(wire, fahrenheit ? "fahrenheit" : "celsius")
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
  const current = bounds ? temperatureFromWire(bounds.presetWire, unit) : 0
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
    <View style={controlStyles.column}>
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
