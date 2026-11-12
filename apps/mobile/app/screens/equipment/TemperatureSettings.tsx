import { useEffect, useState } from "react"
import { View } from "react-native"
import { temperatureRange } from "@espr/happygo-ble"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"

import { Choices, Field, styles, temperature, type ControlProps } from "./controls"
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
  act,
  save,
}: ControlProps) {
  const [target, setTarget] = useState<number>()
  const [name, setName] = useState("")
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
    if (minWire == null || maxWire == null || presetWire == null) return
    setTarget(pickerRange(minWire, maxWire, presetWire, fahrenheit).value)
  }, [minWire, maxWire, presetWire, fahrenheit])
  const value = target ?? range?.value
  return (
    <View style={styles.column}>
      <Choices
        label={t.unit}
        values={["°C", "°F"]}
        selected={fahrenheit ? 1 : 0}
        disabled={pending}
        onSelect={(index) => {
          void save(() => session.setTemperatureUnit(device.id, index ? "fahrenheit" : "celsius"))
        }}
      />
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
            disabled={unavailable}
            onChange={setTarget}
          />
          <Button
            text={t.setTemperature}
            disabled={unavailable || locked}
            onPress={() => {
              void save(() => session.setTemperature(device.id, value, unit))
            }}
          />
          <Field
            label={t.presetName}
            value={name}
            onChange={setName}
            numericInput={false}
            disabled={pending}
          />
          <Button
            text={t.savePreset}
            disabled={pending || !name.trim()}
            onPress={() => {
              void save(() => session.savePreset(device.id, name, value, unit))
            }}
          />
          {(device.presets ?? []).map((preset) => (
            <View key={preset.name} style={styles.column}>
              <Text
                text={`${preset.name} · ${Math.round(temperature(preset.wire, fahrenheit))} °${fahrenheit ? "F" : "C"}`}
              />
              <View style={styles.row}>
                <Button
                  text={t.apply}
                  disabled={unavailable || locked}
                  onPress={() => {
                    void save(() => session.setTemperature(device.id, preset.wire, "fahrenheit"))
                  }}
                />
                <Button
                  text={t.removePreset}
                  disabled={pending}
                  onPress={() => {
                    void act(() => session.removePreset(device.id, preset.name))
                  }}
                />
              </View>
            </View>
          ))}
        </>
      )}
    </View>
  )
}
