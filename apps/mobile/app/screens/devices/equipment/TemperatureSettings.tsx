import { useEffect, useState, type ReactNode } from "react"
import { View } from "react-native"
import { temperatureRange } from "@espr/happygo-ble"

import { Button } from "@/components/Button"

import { Choices, styles, temperature, type ControlProps } from "./controls"
import { NumberPicker } from "./NumberPicker"

function pickerRange(minWire: number, maxWire: number, presetWire: number, fahrenheit: boolean) {
  const bounds = temperatureRange(minWire, maxWire, fahrenheit ? "fahrenheit" : "celsius")
  const low = Math.min(bounds.min, bounds.max)
  const high = Math.max(bounds.min, bounds.max)
  const preset = Math.round(temperature(presetWire, fahrenheit))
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
  const range = bounds
    ? pickerRange(bounds.minWire, bounds.maxWire, bounds.presetWire, fahrenheit)
    : null
  useEffect(() => {
    if (autoSaving) return
    if (minWire == null || maxWire == null || presetWire == null) return
    setTarget(pickerRange(minWire, maxWire, presetWire, fahrenheit).value)
  }, [minWire, maxWire, presetWire, fahrenheit, autoSaving])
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
    <View style={styles.column}>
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
      <Choices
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
