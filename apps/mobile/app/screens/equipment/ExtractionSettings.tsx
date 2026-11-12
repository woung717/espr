import { useEffect, useState } from "react"
import { View } from "react-native"
import type { RangeValue } from "@espr/happygo-ble"

import { Button } from "@/components/Button"

import { styles, type ControlProps } from "./controls"
import { ValueSlider } from "./ValueSlider"

interface WorkState {
  pressure: number
  soaking: number
  standstill: number
  extraction?: number
}

function aligned(value: number, range: RangeValue, step = 1) {
  const steps = Math.max(0, Math.round((range.max - range.min) / step))
  const index = Math.min(steps, Math.max(0, Math.round((value - range.min) / step)))
  return range.min + index * step
}

function pressureLevel(value: number, range: RangeValue) {
  const third = (range.max - range.min) / 3
  if (value <= range.min + third) return 0
  if (value <= range.min + 2 * third) return 1
  return 2
}

export function ExtractionSettings({
  device,
  session,
  t,
  unavailable,
  locked,
  save,
}: ControlProps) {
  const work = device.workParameters
  const [parameters, setParameters] = useState<WorkState>({
    pressure: 0,
    soaking: 0,
    standstill: 0,
  })
  useEffect(() => {
    if (!work) return
    setParameters({
      pressure: aligned(work.pressure.value, work.pressure),
      soaking: aligned(work.soaking.value, work.soaking),
      standstill: aligned(work.standstill.value, work.standstill),
      ...(work.extraction
        ? { extraction: aligned(work.extraction.value, work.extraction, 10) }
        : {}),
    })
  }, [work])
  return (
    <View style={styles.column}>
      {work && (
        <>
          <ValueSlider
            label={t.pressure}
            value={parameters.pressure}
            min={work.pressure.min}
            max={work.pressure.max}
            disabled={unavailable || locked}
            valueText={t.pressureLevels[pressureLevel(parameters.pressure, work.pressure)]}
            onChange={(pressure) => setParameters((current) => ({ ...current, pressure }))}
          />
          <ValueSlider
            label={t.soaking}
            value={parameters.soaking}
            min={work.soaking.min}
            max={work.soaking.max}
            disabled={unavailable || locked}
            onChange={(soaking) => setParameters((current) => ({ ...current, soaking }))}
          />
          <ValueSlider
            label={t.standstill}
            value={parameters.standstill}
            min={work.standstill.min}
            max={work.standstill.max}
            disabled={unavailable || locked}
            onChange={(standstill) => setParameters((current) => ({ ...current, standstill }))}
          />
          {work.extraction && parameters.extraction != null && (
            <ValueSlider
              label={t.extraction}
              value={parameters.extraction}
              min={work.extraction.min}
              max={work.extraction.max}
              step={10}
              disabled={unavailable || locked}
              onChange={(extraction) => setParameters((current) => ({ ...current, extraction }))}
            />
          )}
          <Button
            text={t.saveParameters}
            disabled={unavailable || locked}
            onPress={() => {
              void save(() =>
                session.setWorkParameters(device.id, {
                  pressure: parameters.pressure,
                  soaking: parameters.soaking,
                  standstill: parameters.standstill,
                  ...(work.extraction && parameters.extraction != null
                    ? { extraction: parameters.extraction }
                    : {}),
                }),
              )
            }}
          />
        </>
      )}
    </View>
  )
}
