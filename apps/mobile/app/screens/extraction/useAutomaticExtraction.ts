import { useEffect, useRef, useState } from "react"
import { temperatureDisplay, temperatureFromWire } from "@espr/happygo-ble"
import { useMMKVString } from "react-native-mmkv"

import { translationsFor } from "@/i18n"
import type { AutomaticExtractionSession, SessionSnapshot } from "@/services/devices/types"
import { doseRange, doseStorageKey, stepDose } from "@/services/extraction/dose"
import { extractionTimeline } from "@/services/extraction/extractionTimeline"
import type { ExtractionProfile, ExtractionRecord } from "@/services/extraction/types"
import { useAutomaticRequestKeepAwake } from "@/services/keepAwake"
import { storage } from "@/utils/storage"

import type { AutomaticExtractionSection } from "./AutomaticExtractionSettings"
import {
  profileValues,
  resolveAutomaticProfile,
  useEnsureAutomaticProfile,
  type RecipeValues,
} from "./automaticProfile"
import { extractionResultFlow } from "./chartGeometry"

/** Controller state and derived readiness for one automatic-extraction panel. */
export function useAutomaticExtraction(
  session: AutomaticExtractionSession | null,
  state: SessionSnapshot,
  korean: boolean,
) {
  const translations = translationsFor(korean ? "ko" : "en")
  const t = translations.extraction
  const equipmentT = translations.equipment
  const [savedDose, saveDose] = useMMKVString(doseStorageKey, storage)
  const initialDose =
    savedDose != null && Number(savedDose) >= doseRange.min && Number(savedDose) <= doseRange.max
      ? Number(savedDose).toFixed(1)
      : "18.0"
  const [dose, setDose] = useState(initialDose)
  const [target, setTarget] = useState((Number(initialDose) * 2).toFixed(1))
  const changeDose = (value: string) => {
    const normalized = value.replace(",", ".")
    setDose(normalized)
    if (
      Number.isFinite(Number(normalized)) &&
      Number(normalized) >= doseRange.min &&
      Number(normalized) <= doseRange.max
    ) {
      saveDose(normalized)
      setTarget((Number(normalized) * 2).toFixed(1))
    }
  }
  const nudge = (value: string, delta: number, min: number, max: number) => {
    const current = Number(value)
    const next = Math.min(max, Math.max(min, (Number.isFinite(current) ? current : min) + delta))
    return next.toFixed(1)
  }
  const changeDoseBy = (delta: number) => changeDose(stepDose(dose, delta))
  const changeTargetBy = (delta: number) => setTarget((value) => nudge(value, delta, 1, 200))
  const [mode, setMode] = useState<"hotExtraction" | "onlyExtraction">("hotExtraction")
  const [error, setError] = useState<string>()
  const [requesting, setRequesting] = useState(false)
  useAutomaticRequestKeepAwake(requesting)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsError, setSettingsError] = useState<string>()
  const [settingsSection, setSettingsSection] = useState<AutomaticExtractionSection>("temperature")
  const settingsScrollRef = useRef<import("react-native").ScrollView>(null)
  const [presetsOpen, setPresetsOpen] = useState(false)
  const [localProfile, setLocalProfile] = useState<ExtractionProfile>()
  const [savedFailedId, setSavedFailedId] = useState<string>()
  const [record, setRecord] = useState<ExtractionRecord>()
  const [dismissedId, dismissResult] = useMMKVString("espr.extraction.dismissedResult.v1", storage)
  const shot = state.automaticExtraction
  const timeline = shot ? extractionTimeline(shot) : undefined
  const active = !!shot && !["completed", "fault"].includes(shot.phase)
  const busy = requesting || active
  const showingShot = !!shot && (active || dismissedId !== shot.id)
  const [progressOpen, setProgressOpen] = useState(false)
  const progressShotId = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!shot?.id || !showingShot) return
    if (progressShotId.current === shot.id) return
    progressShotId.current = shot.id
    setProgressOpen(true)
  }, [showingShot, shot?.id])
  const machine = state.devices.find((d) => d.category === "machine" && d.registered && d.selected)
  const scale = state.devices.find((d) => d.category === "scale" && d.registered && d.selected)
  const devMode = state.devMode === true
  const machineReady =
    !!machine &&
    machine.state === "ready" &&
    !machine.initializing &&
    !machine.commandPending &&
    machine.operation === "idle"
  const scaleReady =
    !!scale && scale.state === "ready" && !scale.initializing && !scale.commandPending
  const devSimulation = devMode && !(machineReady && scaleReady)
  const fahrenheit = machine?.temperatureUnit === "fahrenheit"
  const temperatureUnit = fahrenheit ? "F" : "C"
  const currentTemperature = machine?.state === "ready" ? machine.temperature : null
  const targetWire = machine?.state === "ready" ? machine.temperatureSettings?.presetWire : null
  const temperatureText =
    currentTemperature == null
      ? "—"
      : fahrenheit
        ? temperatureDisplay(currentTemperature, "fahrenheit")
        : currentTemperature
  const storedProfile =
    machine?.automaticExtractionProfile ?? machine?.lastKnown?.automaticExtractionProfile
  const currentWork = machine?.workParameters
  const defaultRecipe: RecipeValues = devSimulation
    ? {
        ...profileValues({
          wire: 199,
          unit: "celsius",
          parameters: { pressure: 8, soaking: 0, standstill: 0, extraction: 200 },
        }),
        name: t.devDefaultSettings,
      }
    : { unit: machine?.temperatureUnit ?? "celsius" }
  const currentProfile: ExtractionProfile | undefined =
    targetWire != null && currentWork
      ? {
          wire: targetWire,
          unit: machine?.temperatureUnit ?? "celsius",
          parameters: {
            pressure: currentWork.pressure.value,
            soaking: currentWork.soaking.value,
            standstill: currentWork.standstill.value,
            ...(currentWork.extraction ? { extraction: currentWork.extraction.value } : {}),
          },
        }
      : undefined
  const { activeProfile, startProfile } = resolveAutomaticProfile({
    localProfile,
    storedProfile,
    currentProfile,
    devSimulation,
  })
  const selectedRecipe: RecipeValues = activeProfile ? profileValues(activeProfile) : defaultRecipe
  const recipeTemperatureText =
    selectedRecipe.temperature == null
      ? "—"
      : `${selectedRecipe.temperature}°${selectedRecipe.unit === "fahrenheit" ? "F" : "C"}`
  const targetCelsius =
    selectedRecipe.wire != null && Number.isFinite(selectedRecipe.wire)
      ? temperatureFromWire(selectedRecipe.wire, "celsius")
      : null
  const cooling =
    requesting &&
    !active &&
    !devSimulation &&
    mode === "hotExtraction" &&
    currentTemperature != null &&
    targetCelsius != null &&
    currentTemperature > targetCelsius
  const syntheticWeight =
    devSimulation && active && shot ? (shot.finalGrams ?? shot.weightGrams) : undefined
  const weightText =
    scale?.state === "ready" && scale.weightGrams != null
      ? `${scale.weightGrams.toFixed(1)} g`
      : syntheticWeight != null
        ? `${syntheticWeight.toFixed(1)} g`
        : devMode
          ? "0.0 g"
          : "— g"
  const settingsEditable =
    !!session && !active && !!activeProfile && (machine?.state === "ready" || devSimulation)
  const settingsAvailable = settingsEditable && !requesting
  const presetAvailable = settingsEditable && !!machine
  useEffect(() => {
    if (!settingsEditable) {
      setSettingsOpen(false)
      setPresetsOpen(false)
    }
  }, [settingsEditable])
  useEnsureAutomaticProfile({
    session,
    machineId: machine?.id,
    enabled: settingsEditable && !!machine && !machine.initializing && !machine.commandPending,
    targetWire,
    currentWork,
    storedProfile,
    localProfile,
  })
  // The setup stays visible while a connected device is busy. Readiness is a
  // separate gate for the start button, so temporary command writes and a
  // running shot never look like a lost Bluetooth connection.
  const machineConnected = !!machine && machine.state === "ready" && !machine.initializing
  const scaleConnected = !!scale && scale.state === "ready" && !scale.initializing
  const connected =
    !!session &&
    (devMode || state.bluetoothState === "poweredOn") &&
    (devMode || (machineConnected && scaleConnected))
  const ready =
    connected &&
    (devSimulation || (machineReady && scaleReady)) &&
    Number.isFinite(Number(dose)) &&
    Number(dose) >= 1 &&
    Number(dose) <= 40 &&
    Number.isFinite(Number(target)) &&
    Number(target) >= 1 &&
    Number(target) <= 200
  useEffect(() => {
    if (!session) return
    let mounted = true
    const load = async () => {
      const id = shot?.id
      const record = id ? await session.getExtractionRecord(id) : undefined
      if (mounted) setRecord(record)
    }
    void load().catch(() => {})
    const timer = active ? setInterval(() => void load().catch(() => {}), 1000) : undefined
    return () => {
      mounted = false
      if (timer) clearInterval(timer)
    }
  }, [session, shot?.id, shot?.phase, active])
  const act = async (action: () => Promise<void>, failureMessage = t.error) => {
    setError(undefined)
    setRequesting(true)
    try {
      await action()
    } catch {
      setError(failureMessage)
    } finally {
      setRequesting(false)
    }
  }
  const saveSettings = async (profile: ExtractionProfile) => {
    setSettingsError(undefined)
    setRequesting(true)
    try {
      if (
        machine &&
        session &&
        machine.state === "ready" &&
        machine.temperatureSettings &&
        machine.workParameters
      ) {
        await session.setAutomaticExtractionProfile(machine.id, profile)
        setLocalProfile(undefined)
      } else {
        setLocalProfile(profile)
      }
      setSettingsOpen(false)
    } catch {
      setSettingsError(t.settingsError)
    } finally {
      setRequesting(false)
    }
  }
  const resultFlow = extractionResultFlow(
    shot,
    active,
    scaleReady ? scale?.flowGramsPerSecond : undefined,
  )
  return {
    t,
    equipmentT,
    dose,
    target,
    setTarget,
    changeDose,
    changeDoseBy,
    changeTargetBy,
    mode,
    setMode,
    error,
    setError,
    requesting,
    historyOpen,
    setHistoryOpen,
    settingsOpen,
    setSettingsOpen,
    settingsError,
    setSettingsError,
    settingsSection,
    setSettingsSection,
    settingsScrollRef,
    presetsOpen,
    setPresetsOpen,
    setLocalProfile,
    savedFailedId,
    setSavedFailedId,
    record,
    dismissResult,
    shot,
    timeline,
    active,
    busy,
    progressOpen,
    setProgressOpen,
    machine,
    scale,
    devSimulation,
    temperatureText,
    temperatureUnit,
    activeProfile,
    startProfile,
    selectedRecipe,
    recipeTemperatureText,
    weightText,
    settingsAvailable,
    presetAvailable,
    connected,
    ready,
    cooling,
    act,
    saveSettings,
    resultFlow,
  }
}
