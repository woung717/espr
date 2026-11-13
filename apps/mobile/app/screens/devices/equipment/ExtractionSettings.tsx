import { useEffect, useRef, useState } from "react"
import { View } from "react-native"
import type { RangeValue } from "@espr/happygo-ble"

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
  autoSave,
  autoSaving,
}: ControlProps) {
  const work = device.workParameters
  const [parameters, setParameters] = useState<WorkState>({
    pressure: 0,
    soaking: 0,
    standstill: 0,
  })
  const latest = useRef(parameters)
  latest.current = parameters
  useEffect(() => {
    if (!work || autoSaving) return
    setParameters({
      pressure: aligned(work.pressure.value, work.pressure),
      soaking: aligned(work.soaking.value, work.soaking),
      standstill: aligned(work.standstill.value, work.standstill),
      ...(work.extraction
        ? { extraction: aligned(work.extraction.value, work.extraction, 10) }
        : {}),
    })
  }, [work, autoSaving])
  function changeParameter(key: keyof WorkState, value: number) {
    if (latest.current[key] === value) return
    const next = { ...latest.current, [key]: value }
    latest.current = next
    setParameters(next)
    const labels = {
      pressure: t.pressure,
      soaking: t.soaking,
      standstill: t.standstill,
      extraction: t.extraction,
    }
    const displayed =
      key === "pressure" && work
        ? `${t.pressureLevels[pressureLevel(value, work.pressure)]}(${value})`
        : String(value)
    autoSave(() => session.setWorkParameters(device.id, next), `${labels[key]}: ${displayed}`)
  }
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
            valueText={`${t.pressureLevels[pressureLevel(parameters.pressure, work.pressure)]}(${parameters.pressure})`}
            onChange={(value) => changeParameter("pressure", value)}
          />
          <ValueSlider
            label={t.soaking}
            value={parameters.soaking}
            min={work.soaking.min}
            max={work.soaking.max}
            disabled={unavailable || locked}
            onChange={(value) => changeParameter("soaking", value)}
          />
          <ValueSlider
            label={t.standstill}
            value={parameters.standstill}
            min={work.standstill.min}
            max={work.standstill.max}
            disabled={unavailable || locked}
            onChange={(value) => changeParameter("standstill", value)}
          />
          {work.extraction && parameters.extraction != null && (
            <ValueSlider
              label={t.extraction}
              value={parameters.extraction}
              min={work.extraction.min}
              max={work.extraction.max}
              step={10}
              disabled={unavailable || locked}
              onChange={(value) => changeParameter("extraction", value)}
            />
          )}
        </>
      )}
    </View>
  )
}
