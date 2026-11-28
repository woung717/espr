import { useEffect, useRef, useState, type RefObject } from "react"
import { StyleSheet, View, type LayoutChangeEvent, type ScrollView } from "react-native"
import { temperatureRange, temperatureToWire } from "@espr/happygo-ble"

import { Button } from "@/components/Button"
import type { ExtractionProfile } from "@/services/extraction/types"

import { extractionLabels as labels } from "./extractionLabels"
import type { DeviceRecord } from "../../../modules/device-session/types"
import {
  en as equipmentEn,
  ko as equipmentKo,
  temperature as displayTemperature,
} from "../devices/equipment/controls"
import { NumberPicker } from "../devices/equipment/NumberPicker"
import { ValueSlider } from "../devices/equipment/ValueSlider"

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const integer = (value: number, min: number, max: number) =>
  clamp(Math.round(value), Math.min(min, max), Math.max(min, max))
const stepped = (value: number, min: number, max: number, step: number) => {
  const low = Math.min(min, max)
  const high = Math.max(min, max)
  return clamp(low + Math.round((value - low) / step) * step, low, high)
}

export type AutomaticExtractionSection =
  "temperature" | "pressure" | "preinfusion" | "wait" | "extraction"

/**
 * Draft editor for the phone-side automatic-extraction profile. The save callback only
 * stores the profile; it never writes work parameters or temperature to the machine.
 */
export function AutomaticExtractionSettings({
  profile,
  machine,
  korean,
  saving,
  initialSection,
  scrollRef,
  onSave,
}: {
  profile: ExtractionProfile
  machine?: DeviceRecord
  korean: boolean
  saving: boolean
  initialSection: AutomaticExtractionSection
  scrollRef: RefObject<ScrollView | null>
  onSave: (profile: ExtractionProfile) => void
}) {
  const t = korean ? labels.ko : labels.en
  const equipmentT = korean ? equipmentKo : equipmentEn
  const unit = profile.unit
  const fahrenheit = unit === "fahrenheit"
  const temperatureBounds = machine?.temperatureSettings
  const minWire = Math.min(temperatureBounds?.minWire ?? 100, temperatureBounds?.maxWire ?? 204)
  const maxWire = Math.max(temperatureBounds?.minWire ?? 100, temperatureBounds?.maxWire ?? 204)
  const range = temperatureRange(minWire, maxWire, unit)
  const temperatureMin = Math.min(range.min, range.max)
  const temperatureMax = Math.max(range.min, range.max)
  const [temperature, setTemperature] = useState(() =>
    integer(displayTemperature(profile.wire, fahrenheit), temperatureMin, temperatureMax),
  )
  const work = machine?.workParameters
  const pressureMin = work?.pressure.min ?? 1
  const pressureMax = work?.pressure.max ?? 15
  const soakingMin = work?.soaking.min ?? 0
  const soakingMax = work?.soaking.max ?? 10
  const standstillMin = work?.standstill.min ?? 0
  const standstillMax = work?.standstill.max ?? 10
  const extractionSupported = !!work?.extraction || profile.parameters.extraction != null
  const extractionMin = work?.extraction?.min ?? 30
  const extractionMax = work?.extraction?.max ?? 250
  const [pressure, setPressure] = useState(() =>
    integer(profile.parameters.pressure, pressureMin, pressureMax),
  )
  const [soaking, setSoaking] = useState(() =>
    integer(profile.parameters.soaking, soakingMin, soakingMax),
  )
  const [standstill, setStandstill] = useState(() =>
    integer(profile.parameters.standstill, standstillMin, standstillMax),
  )
  const [extraction, setExtraction] = useState(() =>
    stepped(profile.parameters.extraction ?? 200, extractionMin, extractionMax, 10),
  )
  const scrolled = useRef(false)
  const offsets = useRef<Partial<Record<AutomaticExtractionSection, number>>>({})
  const scrollToSection = () => {
    if (scrolled.current) return
    const y = offsets.current[initialSection]
    if (y == null) return
    scrolled.current = true
    requestAnimationFrame(() =>
      requestAnimationFrame(() =>
        scrollRef.current?.scrollTo({ y: Math.max(0, y - 8), animated: false }),
      ),
    )
  }
  useEffect(() => {
    const timer = setTimeout(scrollToSection, 100)
    return () => clearTimeout(timer)
  })
  const remember = (section: AutomaticExtractionSection) => (event: LayoutChangeEvent) => {
    offsets.current[section] = event.nativeEvent.layout.y
    if (section === initialSection) scrollToSection()
  }
  return (
    <View style={styles.form}>
      <View onLayout={remember("temperature")}>
        <NumberPicker
          label={equipmentT.temperature}
          value={temperature}
          min={temperatureMin}
          max={temperatureMax}
          unit={`°${fahrenheit ? "F" : "C"}`}
          decreaseLabel={equipmentT.decrease}
          increaseLabel={equipmentT.increase}
          disabled={saving}
          onChange={setTemperature}
        />
      </View>
      <View onLayout={remember("pressure")}>
        <ValueSlider
          label={equipmentT.pressure}
          value={pressure}
          min={pressureMin}
          max={pressureMax}
          disabled={saving}
          onChange={setPressure}
        />
      </View>
      <View onLayout={remember("preinfusion")}>
        <ValueSlider
          label={equipmentT.soaking}
          value={soaking}
          min={soakingMin}
          max={soakingMax}
          disabled={saving}
          onChange={setSoaking}
        />
      </View>
      <View onLayout={remember("wait")}>
        <ValueSlider
          label={equipmentT.standstill}
          value={standstill}
          min={standstillMin}
          max={standstillMax}
          disabled={saving}
          onChange={setStandstill}
        />
      </View>
      {extractionSupported && (
        <View onLayout={remember("extraction")}>
          <ValueSlider
            label={equipmentT.extraction}
            value={extraction}
            min={extractionMin}
            max={extractionMax}
            step={10}
            disabled={saving}
            onChange={setExtraction}
          />
        </View>
      )}
      <Button
        text={t.save}
        preset="filled"
        disabled={saving}
        onPress={() =>
          onSave({
            wire: temperatureToWire(temperature, unit),
            unit,
            parameters: {
              pressure,
              soaking,
              standstill,
              ...(extractionSupported ? { extraction } : {}),
            },
          })
        }
      />
    </View>
  )
}

const styles = StyleSheet.create({
  form: { gap: 14 },
})
