import { useEffect, useState, type ReactNode } from "react"
import { View } from "react-native"
import { temperatureFromWire, temperatureRange, type TemperatureUnit } from "@espr/happygo-ble"

import { Button } from "@/components/Button"
import { ControlChoices, controlStyles } from "@/components/FormControls"
import { NumberPicker } from "@/components/NumberPicker"

import type { ControlProps } from "./ControlParts"

function pickerRange(minWire: number, maxWire: number, presetWire: number, unit: TemperatureUnit) {
  const bounds = temperatureRange(minWire, maxWire, unit)
  const low = Math.min(bounds.min, bounds.max)
  const high = Math.max(bounds.min, bounds.max)
  const preset = temperatureFromWire(presetWire, unit)
  return { min: low, max: high, value: Math.min(high, Math.max(low, preset)) }
}

export function TemperatureSettings({
  device,
  session,
  t,
  pending,
  unavailable,
  locked,
  save,
  presetsEnabled = true,
  autoSave,
  autoSaving,
  children,
  onSavePreset,
}: ControlProps & {
  presetsEnabled?: boolean
  children?: ReactNode
  onSavePreset: (value: number, unit: "celsius" | "fahrenheit") => void
}) {
  const [target, setTarget] = useState<number>()
  const fahrenheit = device.temperatureUnit === "fahrenheit"
  const unit = fahrenheit ? "fahrenheit" : "celsius"
  const bounds = device.temperatureSettings
  const minWire = bounds?.minWire
  const maxWire = bounds?.maxWire
  const presetWire = bounds?.presetWire
  const range = bounds ? pickerRange(bounds.minWire, bounds.maxWire, bounds.presetWire, unit) : null
  useEffect(() => {
    if (autoSaving) return
    if (minWire == null || maxWire == null || presetWire == null) return
    setTarget(pickerRange(minWire, maxWire, presetWire, unit).value)
  }, [minWire, maxWire, presetWire, unit, autoSaving])
  function changeTarget(next: number) {
    if (next === (target ?? range?.value)) return
    setTarget(next)
    autoSave(
      () => session.setTemperature(device.id, next, unit),
      `${t.temperature}: ${next} °${fahrenheit ? "F" : "C"}`,
    )
  }
  const value = target ?? range?.value
  return (
    <View style={controlStyles.column}>
      {range && value != null && (
        <>
          <NumberPicker
            label={t.temperature}
            value={value}
            min={range.min}
            max={range.max}
            unit={`°${fahrenheit ? "F" : "C"}`}
            decreaseLabel={t.decrease}
            increaseLabel={t.increase}
            disabled={unavailable || locked}
            onChange={changeTarget}
          />
        </>
      )}
      <ControlChoices
        fill
        label={t.unit}
        values={["°C", "°F"]}
        selected={fahrenheit ? 1 : 0}
        disabled={pending}
        emphasizeSelectedText
        onSelect={(index) => {
          void save(
            () => session.setTemperatureUnit(device.id, index ? "fahrenheit" : "celsius"),
            `${t.unit}: °${index ? "F" : "C"}`,
          )
        }}
      />
      {children}
      {presetsEnabled && range && value != null && (
        <>
          <Button
            text={t.savePreset}
            disabled={pending || autoSaving || unavailable || locked || !device.workParameters}
            onPress={() => onSavePreset(value, unit)}
          />
        </>
      )}
    </View>
  )
}
