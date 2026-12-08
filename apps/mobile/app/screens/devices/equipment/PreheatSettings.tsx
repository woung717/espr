import { useState } from "react"
import { StyleSheet, Switch, View } from "react-native"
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
  onStart: (value: number, unit: TemperatureUnit, includeExtraction: boolean) => void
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
  const [includeExtraction, setIncludeExtraction] = useState(
    () => device.preheatExtraction !== false,
  )
  if (!range) return null
  const value = Math.min(range.max, Math.max(range.min, target))
  return (
    <View style={controlStyles.column}>
      <Text
        text={includeExtraction ? t.preheatHint : t.preheatHeatOnlyHint}
        style={{ color: colors.textDim }}
      />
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
      <View
        style={[
          styles.extractionRow,
          { backgroundColor: colors.surface, borderColor: colors.border },
        ]}
      >
        <Text text={t.preheatExtraction} preset="bold" style={styles.extractionLabel} />
        <Switch
          accessibilityLabel={t.preheatExtraction}
          disabled={pending || unavailable || locked}
          value={includeExtraction}
          onValueChange={setIncludeExtraction}
          thumbColor={colors.machineText}
          trackColor={{ false: colors.border, true: colors.success }}
          ios_backgroundColor={colors.border}
        />
      </View>
      <Button
        preset="filled"
        text={t.startPreheat}
        disabled={pending || unavailable || locked}
        onPress={() => onStart(value, unit, includeExtraction)}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  extractionLabel: { flex: 1 },
  extractionRow: {
    alignItems: "center",
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
    minHeight: 56,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
})
