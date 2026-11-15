import { useEffect, useState, type ReactNode } from "react"
import { View } from "react-native"
import { temperatureRange } from "@espr/happygo-ble"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"

import { Choices, styles, temperature, type ControlProps } from "./controls"
import { NumberPicker } from "./NumberPicker"
import { PresetNameDialog } from "./PresetNameDialog"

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
  error,
  unavailable,
  locked,
  act,
  save,
  presetsEnabled = true,
  presetsOpen,
  onClosePresets,
  autoSave,
  autoSaving,
  children,
}: ControlProps & {
  presetsEnabled?: boolean
  presetsOpen: boolean
  onClosePresets: () => void
  children?: ReactNode
}) {
  const [target, setTarget] = useState<number>()
  const [name, setName] = useState("")
  const [naming, setNaming] = useState(false)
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
      {presetsEnabled && presetsOpen && (
        <View style={styles.column}>
          <Text text={t.loadPreset} preset="bold" />
          {!device.presets?.length && <Text text={t.noPresets} />}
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
                    changeTarget(
                      pickerRange(bounds!.minWire, bounds!.maxWire, preset.wire, fahrenheit).value,
                    )
                    onClosePresets()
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
        </View>
      )}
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
            disabled={pending}
            onPress={() => {
              setName("")
              setNaming(true)
            }}
          />
          {naming && (
            <PresetNameDialog
              t={t}
              error={error}
              name={name}
              pending={pending}
              onChange={setName}
              onCancel={() => setNaming(false)}
              onSave={() => {
                void save(
                  () => session.savePreset(device.id, name.trim(), value, unit),
                  `${t.savePreset}: ${name.trim()} · ${value} °${fahrenheit ? "F" : "C"}`,
                ).then((saved) => {
                  if (saved) {
                    setNaming(false)
                    setName("")
                  }
                })
              }}
            />
          )}
        </>
      )}
    </View>
  )
}
