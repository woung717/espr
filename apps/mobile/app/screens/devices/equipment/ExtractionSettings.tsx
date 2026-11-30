import { useEffect, useRef, useState } from "react"
import { View } from "react-native"
import type { RangeValue } from "@espr/happygo-ble"

import { controlStyles } from "@/components/FormControls"
import { ValueSlider } from "@/components/ValueSlider"

import type { ControlProps } from "./ControlParts"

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
  function previewParameter(key: keyof WorkState, value: number) {
    if (latest.current[key] === value) return
    const next = { ...latest.current, [key]: value }
    latest.current = next
    setParameters(next)
  }
  function commitParameter(key: keyof WorkState, value: number) {
    if (latest.current[key] !== value) {
      const next = { ...latest.current, [key]: value }
      latest.current = next
      setParameters(next)
    }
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
    const snapshot = { ...latest.current, [key]: value }
    autoSave(() => session.setWorkParameters(device.id, snapshot), `${labels[key]}: ${displayed}`)
  }
  return (
    <View style={controlStyles.column}>
      {work && (
        <>
          <ValueSlider
            label={t.pressure}
            value={parameters.pressure}
            min={work.pressure.min}
            max={work.pressure.max}
            disabled={unavailable || locked}
            valueText={`${t.pressureLevels[pressureLevel(parameters.pressure, work.pressure)]}(${parameters.pressure})`}
            onChange={(value) => previewParameter("pressure", value)}
            onCommit={(value) => commitParameter("pressure", value)}
          />
          <ValueSlider
            label={t.soaking}
            value={parameters.soaking}
            min={work.soaking.min}
            max={work.soaking.max}
            disabled={unavailable || locked}
            onChange={(value) => previewParameter("soaking", value)}
            onCommit={(value) => commitParameter("soaking", value)}
          />
          <ValueSlider
            label={t.standstill}
            value={parameters.standstill}
            min={work.standstill.min}
            max={work.standstill.max}
            disabled={unavailable || locked}
            onChange={(value) => previewParameter("standstill", value)}
            onCommit={(value) => commitParameter("standstill", value)}
          />
          {work.extraction && parameters.extraction != null && (
            <ValueSlider
              label={t.extraction}
              value={parameters.extraction}
              min={work.extraction.min}
              max={work.extraction.max}
              step={10}
              disabled={unavailable || locked}
              onChange={(value) => previewParameter("extraction", value)}
              onCommit={(value) => commitParameter("extraction", value)}
            />
          )}
        </>
      )}
    </View>
  )
}
