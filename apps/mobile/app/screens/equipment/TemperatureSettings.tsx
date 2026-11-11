import { useEffect, useState } from "react"
import { View } from "react-native"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"

import { Choices, Field, numeric, temperature, styles, type ControlProps } from "./controls"

export function TemperatureSettings({
  device,
  session,
  t,
  pending,
  unavailable,
  locked,
  act,
}: ControlProps) {
  const [target, setTarget] = useState("")
  const [name, setName] = useState("")
  const fahrenheit = device.temperatureUnit === "fahrenheit"
  const bounds = device.temperatureSettings
  useEffect(() => {
    if (bounds) setTarget(String(Number(temperature(bounds.presetWire, fahrenheit).toFixed(1))))
  }, [bounds, fahrenheit])
  return (
    <View style={styles.column}>
      <Choices
        label={t.unit}
        values={["°C", "°F"]}
        selected={fahrenheit ? 1 : 0}
        disabled={pending}
        onSelect={(index) => {
          void act(() => session.setTemperatureUnit(device.id, index ? "fahrenheit" : "celsius"))
        }}
      />
      {bounds && (
        <>
          <Text
            text={`${temperature(bounds.minWire, fahrenheit).toFixed(1)}–${temperature(bounds.maxWire, fahrenheit).toFixed(1)} °${fahrenheit ? "F" : "C"}`}
          />
          <Field label={t.temperature} value={target} onChange={setTarget} disabled={unavailable} />
          <Button
            text={t.setTemperature}
            disabled={unavailable || locked}
            onPress={() => {
              void act(() =>
                session.setTemperature(
                  device.id,
                  numeric(target),
                  fahrenheit ? "fahrenheit" : "celsius",
                ),
              )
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
            disabled={pending}
            onPress={() => {
              void act(() =>
                session.savePreset(
                  device.id,
                  name,
                  numeric(target),
                  fahrenheit ? "fahrenheit" : "celsius",
                ),
              )
            }}
          />
          {(device.presets ?? []).map((preset) => (
            <View key={preset.name} style={styles.column}>
              <Text
                text={`${preset.name} · ${temperature(preset.wire, fahrenheit).toFixed(1)} °${fahrenheit ? "F" : "C"}`}
              />
              <View style={styles.row}>
                <Button
                  text={t.apply}
                  disabled={unavailable || locked}
                  onPress={() => {
                    void act(() => session.setTemperature(device.id, preset.wire, "fahrenheit"))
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
