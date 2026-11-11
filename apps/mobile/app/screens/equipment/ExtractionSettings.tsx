import { useEffect, useState } from "react"
import { View } from "react-native"
import type { WorkParameters, RangeValue } from "@espr/happygo-ble"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"

import { Choices, Field, numeric, styles, type ControlProps } from "./controls"

export function ExtractionSettings({ device, session, t, unavailable, locked, act }: ControlProps) {
  const work = device.workParameters
  const [parameters, setParameters] = useState<Record<keyof WorkParameters, string>>({
    pressure: "",
    soaking: "",
    standstill: "",
    extraction: "",
  })
  useEffect(() => {
    if (work)
      setParameters({
        pressure: String(work.pressure.value),
        soaking: String(work.soaking.value),
        standstill: String(work.standstill.value),
        extraction: String(work.extraction?.value ?? ""),
      })
  }, [work])
  const numberField = (key: keyof WorkParameters, label: string, range: RangeValue, step = 1) => (
    <Field
      key={key}
      label={`${label} (${range.min}–${range.max}${step > 1 ? `, +${step}` : ""})`}
      value={parameters[key]}
      disabled={unavailable || locked}
      onChange={(value) => setParameters((current) => ({ ...current, [key]: value }))}
    />
  )
  return (
    <View style={styles.column}>
      {work && (
        <>
          <Text text={t.pressure} />
          {work.pressure.min === 0 && work.pressure.max === 2 ? (
            <Choices
              label={t.pressure}
              values={t.pressureLevels}
              selected={Number(parameters.pressure)}
              disabled={unavailable || locked}
              onSelect={(index) =>
                setParameters((current) => ({ ...current, pressure: String(index) }))
              }
            />
          ) : (
            <View style={styles.row}>
              <Button
                text="−"
                accessibilityLabel={`${t.pressure} −`}
                disabled={unavailable || locked || Number(parameters.pressure) <= work.pressure.min}
                onPress={() =>
                  setParameters((current) => ({
                    ...current,
                    pressure: String(Math.max(work.pressure.min, Number(current.pressure) - 1)),
                  }))
                }
              />
              <Text
                text={
                  t.pressureLevels[
                    Number(parameters.pressure) <=
                    work.pressure.min + (work.pressure.max - work.pressure.min) / 3
                      ? 0
                      : Number(parameters.pressure) <=
                          work.pressure.min + (2 * (work.pressure.max - work.pressure.min)) / 3
                        ? 1
                        : 2
                  ]
                }
              />
              <Button
                text="+"
                accessibilityLabel={`${t.pressure} +`}
                disabled={unavailable || locked || Number(parameters.pressure) >= work.pressure.max}
                onPress={() =>
                  setParameters((current) => ({
                    ...current,
                    pressure: String(Math.min(work.pressure.max, Number(current.pressure) + 1)),
                  }))
                }
              />
            </View>
          )}
          {numberField("soaking", t.soaking, work.soaking)}
          {numberField("standstill", t.standstill, work.standstill)}
          {work.extraction && numberField("extraction", t.extraction, work.extraction, 10)}
          <Button
            text={t.saveParameters}
            disabled={unavailable || locked}
            onPress={() => {
              void act(() =>
                session.setWorkParameters(device.id, {
                  pressure: numeric(parameters.pressure),
                  soaking: numeric(parameters.soaking),
                  standstill: numeric(parameters.standstill),
                  ...(work.extraction ? { extraction: numeric(parameters.extraction) } : {}),
                }),
              )
            }}
          />
        </>
      )}
    </View>
  )
}
