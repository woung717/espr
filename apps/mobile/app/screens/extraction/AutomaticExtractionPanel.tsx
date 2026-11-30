import { useEffect, useRef, useState } from "react"
import {
  Pressable,
  StyleSheet,
  View,
  type ScrollView,
  type StyleProp,
  type TextStyle,
} from "react-native"
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons"
import { useMMKVString } from "react-native-mmkv"

import { AppSheet } from "@/components/AppSheet"
import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { TextField } from "@/components/TextField"
import { translationsFor } from "@/i18n"
import { DEV_DEFAULT_PROFILE } from "@/services/extraction/devSimulation"
import { doseRange, doseStorageKey } from "@/services/extraction/dose"
import { extractionTimeline } from "@/services/extraction/extractionTimeline"
import type { ExtractionProfile, ExtractionRecord } from "@/services/extraction/types"
import { useAppTheme } from "@/theme/context"
import { storage } from "@/utils/storage"

import {
  AutomaticExtractionSettings,
  type AutomaticExtractionSection,
} from "./AutomaticExtractionSettings"
import { BrewingCurve } from "./BrewingCurve"
import { chartTime } from "./chartGeometry"
import { ExtractionHistoryModal } from "./ExtractionHistoryModal"
import type { DeviceSession, SessionSnapshot } from "../../../modules/device-session/types"
import { temperature as displayTemperature } from "../devices/equipment/controls"
import { MachinePresetList } from "../devices/equipment/MachinePresetList"

interface RecipeValues {
  name?: string
  temperature?: number
  unit: "celsius" | "fahrenheit"
  pressure?: number
  soaking?: number
  standstill?: number
  extraction?: number
}
function profileValues(profile: ExtractionProfile): RecipeValues {
  return {
    name: profile.name,
    temperature: Math.round(displayTemperature(profile.wire, profile.unit === "fahrenheit")),
    unit: profile.unit,
    pressure: profile.parameters.pressure,
    soaking: profile.parameters.soaking,
    standstill: profile.parameters.standstill,
    extraction: profile.parameters.extraction,
  }
}

export function AutomaticExtractionPanel({
  session,
  state,
  korean,
  onConnect,
  title,
  titleStyle,
}: {
  session: DeviceSession | null
  state: SessionSnapshot
  korean: boolean
  onConnect: () => void
  title: string
  titleStyle?: StyleProp<TextStyle>
}) {
  const { colors } = useAppTheme().theme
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
  const changeDoseBy = (delta: number) => changeDose(nudge(dose, delta, 1, 40))
  const changeTargetBy = (delta: number) => setTarget((value) => nudge(value, delta, 1, 200))
  const [mode, setMode] = useState<"hotExtraction" | "onlyExtraction">("hotExtraction")
  const [error, setError] = useState<string>()
  const [requesting, setRequesting] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsError, setSettingsError] = useState<string>()
  const [settingsSection, setSettingsSection] = useState<AutomaticExtractionSection>("temperature")
  const settingsScrollRef = useRef<ScrollView>(null)
  const [presetsOpen, setPresetsOpen] = useState(false)
  const [localProfile, setLocalProfile] = useState<ExtractionProfile>()
  const [savedFailedId, setSavedFailedId] = useState<string>()
  const [record, setRecord] = useState<ExtractionRecord>()
  const ensuredProfile = useRef<string | undefined>(undefined)
  const [dismissedId, dismissResult] = useMMKVString("espr.extraction.dismissedResult.v1", storage)
  const shot = state.automaticExtraction
  const currentRecord = record?.summary.id === shot?.id ? record : undefined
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
        ? Number((currentTemperature * 1.8 + 32).toFixed(1))
        : currentTemperature
  const storedProfile =
    machine?.automaticExtractionProfile ?? machine?.lastKnown?.automaticExtractionProfile
  const currentWork = machine?.workParameters
  const defaultRecipe: RecipeValues = devSimulation
    ? {
        ...profileValues(DEV_DEFAULT_PROFILE),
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
  const activeProfile =
    localProfile ??
    storedProfile ??
    currentProfile ??
    (devSimulation ? DEV_DEFAULT_PROFILE : undefined)
  const selectedRecipe: RecipeValues = activeProfile ? profileValues(activeProfile) : defaultRecipe
  const recipeTemperatureText =
    selectedRecipe.temperature == null
      ? "—"
      : `${selectedRecipe.temperature}°${selectedRecipe.unit === "fahrenheit" ? "F" : "C"}`
  const settingsProfile = activeProfile ?? (devSimulation ? DEV_DEFAULT_PROFILE : undefined)
  const startProfile = devSimulation
    ? (localProfile ?? storedProfile ?? currentProfile ?? DEV_DEFAULT_PROFILE)
    : storedProfile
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
  useEffect(() => {
    if (
      !session ||
      !settingsEditable ||
      !machine ||
      machine.initializing ||
      machine.commandPending ||
      storedProfile ||
      localProfile ||
      !currentWork
    )
      return
    if (targetWire == null || ensuredProfile.current === machine.id) return
    ensuredProfile.current = machine.id
    void session.ensureAutomaticExtractionProfile(machine.id).catch(() => {
      ensuredProfile.current = undefined
    })
  }, [currentWork, localProfile, machine, session, settingsEditable, storedProfile, targetWire])
  // The setup stays visible while a connected device is busy. Readiness is a
  // separate gate for the start button, so temporary command writes and a
  // running shot never look like a lost Bluetooth connection.
  const machineConnected = !!machine && machine.state === "ready" && !machine.initializing
  const scaleConnected = !!scale && scale.state === "ready" && !scale.initializing
  const connected =
    !!session &&
    (devMode || state.bluetoothState === "poweredOn") &&
    (devMode || (machineConnected && scaleConnected))
  const setupContent = connected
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
      if (mounted) {
        setRecord(record)
      }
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
  const settingMetric = (
    label: string,
    value: string,
    testID: string,
    section: AutomaticExtractionSection,
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      accessibilityState={{ disabled: !settingsAvailable }}
      disabled={!settingsAvailable}
      onPress={() => {
        setSettingsError(undefined)
        setSettingsSection(section)
        setSettingsOpen(true)
      }}
      style={styles.settingsMetric}
    >
      <Text text={label} size="xxs" style={{ color: colors.textDim }} />
      <View
        style={[
          styles.settingsValue,
          { borderBottomColor: settingsAvailable ? colors.tint : colors.textDim },
        ]}
      >
        <Text
          testID={testID}
          text={value}
          weight="semiBold"
          numberOfLines={1}
          style={{ color: settingsAvailable ? colors.tint : colors.text }}
        />
      </View>
    </Pressable>
  )
  const ratioText =
    Number.isFinite(Number(dose)) && Number(dose) > 0
      ? (Number(target) / Number(dose)).toFixed(1)
      : "—"
  const resultYield = shot ? (shot.finalGrams ?? shot.weightGrams) : 0
  const resultProgress =
    shot?.targetGrams && shot.targetGrams > 0
      ? Math.min(1, Math.max(0, resultYield / shot.targetGrams))
      : 0
  const resultFlow = active
    ? ((scaleReady ? scale?.flowGramsPerSecond : undefined) ?? shot?.controlFlow)
    : shot?.controlFlow
  const resultActionDisabled =
    requesting || shot?.phase === "stopping" || shot?.phase === "settling"
  return (
    <>
      <View
        testID="automatic-page"
        style={styles.page}
        accessibilityElementsHidden={historyOpen || settingsOpen || presetsOpen || progressOpen}
        importantForAccessibility={
          historyOpen || settingsOpen || presetsOpen || progressOpen
            ? "no-hide-descendants"
            : "auto"
        }
      >
        <View style={styles.titleRow}>
          <Text
            testID="page-title"
            text={title}
            style={[titleStyle, { color: colors.text }]}
            weight="semiBold"
          />
          <View style={styles.headerActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.history}
              hitSlop={8}
              onPress={() => setHistoryOpen(true)}
              style={styles.headerButton}
            >
              <Feather name="list" size={21} color={colors.text} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.loadPreset}
              accessibilityState={{ disabled: !presetAvailable }}
              disabled={!presetAvailable}
              hitSlop={8}
              onPress={() => setPresetsOpen(true)}
              style={styles.headerButton}
            >
              <Feather
                name="folder"
                size={21}
                color={presetAvailable ? colors.text : colors.textDim}
              />
            </Pressable>
          </View>
        </View>

        <View style={[styles.automaticCard, { backgroundColor: colors.surfaceMuted }]}>
          <View style={styles.readings}>
            <View
              accessible
              accessibilityLabel={`${t.machine}: ${temperatureText}°${temperatureUnit}`}
              style={styles.reading}
            >
              <Text text={t.machine} size="xxs" style={{ color: colors.textDim }} />
              <Text
                text={`${temperatureText}°${temperatureUnit}`}
                preset="subheading"
                weight="semiBold"
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.7}
              />
            </View>
            <View style={[styles.readingDivider, { backgroundColor: colors.textDim }]} />
            <View
              accessible
              accessibilityLabel={`${t.scale}: ${weightText}`}
              style={styles.reading}
            >
              <Text text={t.scale} size="xxs" style={{ color: colors.textDim }} />
              <Text
                testID="automatic-scale-reading"
                text={weightText}
                preset="subheading"
                weight="semiBold"
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.7}
              />
            </View>
          </View>
        </View>

        {setupContent && (
          <View style={[styles.settingsCard, { backgroundColor: colors.surfaceMuted }]}>
            <View style={styles.settingsMetrics}>
              {settingMetric(
                t.targetTemperature,
                recipeTemperatureText,
                "automatic-recipe-temperature",
                "temperature",
              )}
              <View style={[styles.settingsDivider, { backgroundColor: colors.textDim }]} />
              {settingMetric(
                t.pressure,
                selectedRecipe.pressure == null ? "—" : String(selectedRecipe.pressure),
                "automatic-recipe-pressure",
                "pressure",
              )}
              <View style={[styles.settingsDivider, { backgroundColor: colors.textDim }]} />
              {settingMetric(
                t.time,
                selectedRecipe.extraction == null ? "—" : `${selectedRecipe.extraction} s`,
                "automatic-recipe-time",
                "extraction",
              )}
            </View>
            <View style={styles.settingsMetrics}>
              {settingMetric(
                t.preinfusion,
                selectedRecipe.soaking == null ? "—" : `${selectedRecipe.soaking} s`,
                "automatic-recipe-soaking",
                "preinfusion",
              )}
              <View style={[styles.settingsDivider, { backgroundColor: colors.textDim }]} />
              {settingMetric(
                t.preinfusionWait,
                selectedRecipe.standstill == null ? "—" : `${selectedRecipe.standstill} s`,
                "automatic-recipe-standstill",
                "wait",
              )}
            </View>
          </View>
        )}

        {connected ? (
          <>
            <View style={styles.brewFields}>
              <View style={styles.field}>
                <Text text={t.dose} size="xxs" style={{ color: colors.textDim }} />
                <View style={[styles.stepper, { backgroundColor: colors.surfaceMuted }]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t.decreaseDose}
                    disabled={busy}
                    onPress={() => changeDoseBy(-0.5)}
                    style={[styles.stepButton, { backgroundColor: colors.surface }]}
                  >
                    <Feather
                      name="minus"
                      size={16}
                      color={requesting ? colors.textDim : colors.text}
                    />
                  </Pressable>
                  <TextField
                    containerStyle={styles.stepperField}
                    inputWrapperStyle={[
                      styles.stepperWrapper,
                      { backgroundColor: colors.transparent },
                    ]}
                    style={styles.stepperInput}
                    accessibilityLabel={t.dose}
                    value={dose}
                    onChangeText={changeDose}
                    editable={!busy}
                    keyboardType="decimal-pad"
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t.increaseDose}
                    disabled={busy}
                    onPress={() => changeDoseBy(0.5)}
                    style={[styles.stepButton, { backgroundColor: colors.surface }]}
                  >
                    <Feather
                      name="plus"
                      size={16}
                      color={requesting ? colors.textDim : colors.text}
                    />
                  </Pressable>
                </View>
              </View>
              <Text
                text={`1 : ${ratioText}`}
                size="xxs"
                weight="bold"
                style={[styles.ratio, { color: colors.tint }]}
              />
              <View style={styles.field}>
                <Text text={t.target} size="xxs" style={{ color: colors.textDim }} />
                <View style={[styles.stepper, { backgroundColor: colors.surfaceMuted }]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t.decreaseTarget}
                    disabled={busy}
                    onPress={() => changeTargetBy(-1)}
                    style={[styles.stepButton, { backgroundColor: colors.surface }]}
                  >
                    <Feather
                      name="minus"
                      size={16}
                      color={requesting ? colors.textDim : colors.text}
                    />
                  </Pressable>
                  <TextField
                    containerStyle={styles.stepperField}
                    inputWrapperStyle={[
                      styles.stepperWrapper,
                      { backgroundColor: colors.transparent },
                    ]}
                    style={styles.stepperInput}
                    accessibilityLabel={t.target}
                    value={target}
                    onChangeText={(value) => setTarget(value.replace(",", "."))}
                    editable={!busy}
                    keyboardType="decimal-pad"
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t.increaseTarget}
                    disabled={busy}
                    onPress={() => changeTargetBy(1)}
                    style={[styles.stepButton, { backgroundColor: colors.surface }]}
                  >
                    <Feather
                      name="plus"
                      size={16}
                      color={requesting ? colors.textDim : colors.text}
                    />
                  </Pressable>
                </View>
              </View>
            </View>
            <View
              style={[
                styles.modes,
                { backgroundColor: colors.surfaceMuted, borderColor: colors.border },
              ]}
            >
              {(["hotExtraction", "onlyExtraction"] as const).map((value) => {
                const selected = mode === value
                return (
                  <Pressable
                    key={value}
                    accessibilityRole="radio"
                    accessibilityState={{
                      checked: selected,
                      disabled: busy,
                    }}
                    disabled={busy}
                    onPress={() => setMode(value)}
                    style={[
                      styles.mode,
                      {
                        backgroundColor: selected ? colors.tintInactive : colors.transparent,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.modeIcon,
                        {
                          backgroundColor: selected ? colors.tint : colors.surface,
                        },
                      ]}
                    >
                      <MaterialCommunityIcons
                        name="coffee-maker"
                        size={18}
                        color={selected ? colors.onTint : colors.textDim}
                      />
                      {value === "hotExtraction" && (
                        <MaterialCommunityIcons
                          name="thermometer"
                          size={11}
                          color={selected ? colors.onTint : colors.textDim}
                          style={styles.modeHeat}
                        />
                      )}
                    </View>
                    <Text
                      text={value === "onlyExtraction" ? t.brew : t.heated}
                      size="xs"
                      weight="semiBold"
                      style={[styles.modeLabel, { color: selected ? colors.tint : colors.text }]}
                    />
                  </Pressable>
                )
              })}
            </View>
            <Button
              preset="filled"
              testID="automatic-start"
              text={t.start}
              disabled={!ready || busy}
              onPress={() => {
                void act(async () => {
                  await session!.startAutomaticExtraction({
                    machineId: machine?.id ?? "dev-machine",
                    scaleId: scale?.id ?? "dev-simulation",
                    machineModel: machine?.model ?? "PCM03SMAX",
                    scaleModel: scale?.model ?? "BASIC3",
                    doseGrams: Number(dose),
                    targetGrams: Number(target),
                    mode,
                    ...(startProfile ? { profile: startProfile } : {}),
                  })
                })
              }}
              LeftAccessory={(props) => (
                <Feather name="play" size={16} color={colors.onTint} style={props.style} />
              )}
              style={styles.startButton}
            />
            {!devSimulation && (
              <Text
                text={t.requirement}
                size="xxs"
                style={[styles.centered, { color: colors.textDim }]}
              />
            )}
          </>
        ) : (
          <View testID="automatic-connection-placeholder" style={styles.connectionPlaceholder}>
            <View style={[styles.connectionIcon, { backgroundColor: colors.tintInactive }]}>
              <Feather name="bluetooth" size={28} color={colors.tint} />
            </View>
            <Text
              text={t.connectionRequired}
              preset="subheading"
              weight="semiBold"
              style={styles.centered}
            />
            <Text
              text={t.connectBoth}
              size="xs"
              style={[styles.centered, { color: colors.textDim }]}
            />
            <Button text={t.connectDevices} onPress={onConnect} style={styles.connectButton} />
          </View>
        )}
        {active && (
          <Text
            text={t.foreground}
            size="xxs"
            style={[styles.centered, { color: colors.textDim }]}
          />
        )}
        {error && <Text text={error} accessibilityRole="alert" style={{ color: colors.error }} />}
      </View>
      {settingsOpen && settingsProfile && (
        <AppSheet
          title={t.automaticSettings}
          onClose={() => {
            if (!requesting) setSettingsOpen(false)
          }}
          disabled={busy}
          error={settingsError}
          scrollRef={settingsScrollRef}
        >
          <AutomaticExtractionSettings
            profile={settingsProfile}
            machine={machine}
            korean={korean}
            saving={requesting}
            initialSection={settingsSection}
            scrollRef={settingsScrollRef}
            onSave={(profile) => void saveSettings(profile)}
          />
        </AppSheet>
      )}
      {presetsOpen && machine && session && (
        <AppSheet
          title={t.loadPreset}
          onClose={() => setPresetsOpen(false)}
          disabled={busy}
          error={error}
        >
          <MachinePresetList
            presets={machine.presets ?? []}
            t={equipmentT}
            disabled={!settingsAvailable}
            onApply={(presetId) => {
              void act(async () => {
                await session.selectAutomaticExtractionPreset(machine.id, presetId)
                setLocalProfile(undefined)
                setPresetsOpen(false)
              })
            }}
            onRemove={(presetId) => {
              void act(() => session.removePreset(machine.id, presetId))
            }}
          />
        </AppSheet>
      )}
      {progressOpen && shot && (
        <AppSheet
          title={active ? t.progress : t.result}
          onClose={() => {
            if (active) return
            dismissResult(shot.id)
            setError(undefined)
            setProgressOpen(false)
          }}
          disabled={active}
          panelStyle={styles.resultSheet}
          error={error}
        >
          <View style={styles.result}>
            <View style={styles.resultHeader}>
              <View style={styles.resultStatus}>
                <View style={styles.resultTitle}>
                  <Text
                    text={
                      shot.phase === "extracting" && timeline?.originMs === null
                        ? t.waitingForExtraction
                        : t.phases[shot.phase]
                    }
                    preset="bold"
                  />
                  {!active && (
                    <View
                      accessible
                      accessibilityRole="image"
                      accessibilityLabel={shot.learningApplied ? t.trained : t.excluded}
                    >
                      <MaterialCommunityIcons
                        name={shot.learningApplied ? "school" : "school-outline"}
                        size={15}
                        color={shot.learningApplied ? colors.tint : colors.textDim}
                      />
                    </View>
                  )}
                </View>
                <Text
                  text={chartTime(timeline?.durationMs ?? 0)}
                  size="xs"
                  style={{ color: colors.textDim }}
                />
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={active ? t.stop : t.back}
                accessibilityState={{ disabled: resultActionDisabled }}
                disabled={resultActionDisabled}
                onPress={() => {
                  if (active) void act(() => session!.stopAutomaticExtraction())
                  else {
                    dismissResult(shot.id)
                    setError(undefined)
                    setProgressOpen(false)
                  }
                }}
                style={[
                  styles.resultAction,
                  {
                    backgroundColor: active ? colors.errorBackground : colors.surface,
                    borderColor: active ? colors.error : colors.border,
                  },
                ]}
              >
                <Feather
                  name={active ? "stop-circle" : "corner-up-left"}
                  size={16}
                  color={
                    resultActionDisabled ? colors.textDim : active ? colors.error : colors.text
                  }
                />
                <Text
                  text={active ? t.stop : t.back}
                  size="xs"
                  weight="semiBold"
                  style={{
                    color: resultActionDisabled
                      ? colors.textDim
                      : active
                        ? colors.error
                        : colors.text,
                  }}
                />
              </Pressable>
            </View>
            <View
              style={[
                styles.liveMetrics,
                { borderTopColor: colors.border, borderBottomColor: colors.border },
              ]}
            >
              <View style={styles.liveMetric}>
                <Text text={t.current} size="xxs" style={{ color: colors.textDim }} />
                <Text
                  testID="automatic-yield"
                  text={`${resultYield.toFixed(1)} g`}
                  weight="semiBold"
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.7}
                  style={styles.liveValue}
                />
              </View>
              <View style={[styles.liveDivider, { backgroundColor: colors.border }]} />
              <View style={styles.liveMetric}>
                <Text text={t.time} size="xxs" style={{ color: colors.textDim }} />
                <Text
                  text={chartTime(timeline?.durationMs ?? 0)}
                  weight="semiBold"
                  numberOfLines={1}
                  style={styles.liveValue}
                />
              </View>
              <View style={[styles.liveDivider, { backgroundColor: colors.border }]} />
              <View style={styles.liveMetric}>
                <Text text={t.flow} size="xxs" style={{ color: colors.textDim }} />
                <Text
                  testID="automatic-flow"
                  text={`${resultFlow?.toFixed(1) ?? "—"} g/s`}
                  weight="semiBold"
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.7}
                  style={styles.liveValue}
                />
              </View>
            </View>
            <View style={[styles.progressTrack, { backgroundColor: colors.border }]}>
              <View
                style={[
                  styles.progressFill,
                  { backgroundColor: colors.tint, width: `${resultProgress * 100}%` },
                ]}
              />
            </View>
            {(shot.reason === "stopUnconfirmed" || (!active && shot.reason)) && (
              <View style={[styles.details, { borderTopColor: colors.border }]}>
                {active && shot.reason === "stopUnconfirmed" && (
                  <Text text={t.stopUnconfirmedPending} style={{ color: colors.textDim }} />
                )}
                {!active && shot.reason && (
                  <Text
                    text={t.reasons[shot.reason]}
                    style={{ color: shot.phase === "fault" ? colors.error : colors.textDim }}
                  />
                )}
              </View>
            )}
            <View style={[styles.resultSummary, { borderTopColor: colors.border }]}>
              {!active && shot.errorGrams != null && (
                <View style={styles.liveMetric}>
                  <Text text={t.delta} size="xxs" style={{ color: colors.textDim }} />
                  <Text
                    text={`${shot.errorGrams >= 0 ? "+" : ""}${shot.errorGrams.toFixed(1)} g`}
                    size="xs"
                    weight="semiBold"
                  />
                </View>
              )}
              <View style={styles.liveMetric}>
                <Text text={t.doseTarget} size="xxs" style={{ color: colors.textDim }} />
                <Text
                  text={`${shot.doseGrams?.toFixed(1) ?? "—"} / ${shot.targetGrams?.toFixed(1) ?? "—"} g`}
                  size="xs"
                  weight="semiBold"
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.8}
                />
              </View>
              <View style={styles.liveMetric}>
                <Text text={t.predictionShort} size="xxs" style={{ color: colors.textDim }} />
                <Text
                  text={`${shot.predictedFinalGrams?.toFixed(1) ?? "—"} g`}
                  size="xs"
                  weight="semiBold"
                />
              </View>
            </View>
            {shot.phase === "fault" &&
            (state.automaticExtractionSamples?.length || currentRecord?.samples.length) ? (
              <Button
                text={
                  savedFailedId === shot.id || currentRecord?.summary.manuallySaved
                    ? t.saved
                    : t.saveFailed
                }
                disabled={
                  requesting ||
                  !session ||
                  savedFailedId === shot.id ||
                  currentRecord?.summary.manuallySaved
                }
                onPress={() =>
                  void act(async () => {
                    await session!.saveFailedExtractionRecord(shot.id)
                    setSavedFailedId(shot.id)
                  }, t.saveError)
                }
              />
            ) : null}
            <BrewingCurve
              samples={
                state.automaticExtractionSamples?.length
                  ? state.automaticExtractionSamples
                  : record?.summary.id === shot.id
                    ? record.samples
                    : []
              }
              korean={korean}
              stopElapsedMs={shot.stopElapsedMs}
              timeOriginMs={timeline?.originMs}
            />
            {active && (
              <Text
                text={t.foreground}
                size="xxs"
                style={[styles.centered, { color: colors.textDim }]}
              />
            )}
          </View>
        </AppSheet>
      )}
      {historyOpen && (
        <ExtractionHistoryModal
          session={session}
          extractionActive={active}
          revision={shot ? `${shot.id}:${shot.phase}` : undefined}
          korean={korean}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </>
  )
}
const styles = StyleSheet.create({
  automaticCard: { borderRadius: 16, gap: 10, paddingHorizontal: 12, paddingVertical: 8 },
  brewFields: { alignItems: "center", flexDirection: "row", gap: 9 },
  centered: { textAlign: "center" },
  connectButton: { alignSelf: "stretch", marginTop: 2 },
  connectionIcon: {
    alignItems: "center",
    borderRadius: 24,
    height: 52,
    justifyContent: "center",
    width: 52,
  },
  connectionPlaceholder: {
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 36,
  },
  details: { borderTopWidth: StyleSheet.hairlineWidth, gap: 6, paddingTop: 12 },
  field: { flex: 1, gap: 6, minWidth: 0 },
  headerActions: { alignItems: "center", flexDirection: "row", gap: 2 },
  headerButton: { alignItems: "center", height: 40, justifyContent: "center", width: 40 },
  liveDivider: { alignSelf: "stretch", width: StyleSheet.hairlineWidth },
  liveMetric: { alignItems: "center", flex: 1, gap: 2, minWidth: 0 },
  liveMetrics: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    paddingVertical: 12,
  },
  liveValue: { fontSize: 24, letterSpacing: -0.8, lineHeight: 30 },
  mode: {
    alignItems: "center",
    borderRadius: 12,
    flex: 1,
    flexDirection: "row",
    gap: 9,
    minWidth: 0,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  modeHeat: { bottom: 0, position: "absolute", right: 0 },
  modeIcon: {
    alignItems: "center",
    borderRadius: 9,
    height: 28,
    justifyContent: "center",
    width: 28,
  },
  modeLabel: { flexShrink: 1, lineHeight: 15 },
  modes: {
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: "row",
    gap: 4,
    paddingHorizontal: 4,
    paddingVertical: 3,
  },
  page: { gap: 16 },
  progressFill: { borderRadius: 2, height: "100%" },
  progressTrack: { borderRadius: 2, height: 4, overflow: "hidden" },
  ratio: { alignSelf: "flex-end", marginBottom: 13 },
  reading: {
    alignItems: "center",
    flex: 1,
    gap: 2,
    justifyContent: "center",
    minWidth: 0,
    paddingHorizontal: 2,
  },
  readingDivider: { alignSelf: "stretch", width: StyleSheet.hairlineWidth },
  readings: { flexDirection: "row" },
  result: { gap: 14 },
  resultAction: {
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 10,
  },
  resultHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
  },
  resultSheet: { height: "92%", maxHeight: "92%" },
  resultStatus: { flex: 1, gap: 2 },
  resultSummary: {
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 8,
    paddingTop: 10,
  },
  resultTitle: { alignItems: "center", flexDirection: "row", gap: 6 },
  settingsCard: { borderRadius: 16, gap: 10, padding: 12 },
  settingsDivider: { alignSelf: "stretch", width: StyleSheet.hairlineWidth },
  settingsMetric: { alignItems: "center", flex: 1, gap: 2, minWidth: 0 },
  settingsMetrics: { flexDirection: "row" },
  settingsValue: {
    alignItems: "center",
    borderBottomWidth: 1,
    borderStyle: "dashed",
    flexDirection: "row",
    gap: 4,
    paddingBottom: 1,
  },
  startButton: { borderRadius: 16, minHeight: 52 },
  stepButton: {
    alignItems: "center",
    borderRadius: 9,
    height: 30,
    justifyContent: "center",
    width: 30,
  },
  stepper: { alignItems: "center", borderRadius: 12, flexDirection: "row", padding: 4 },
  stepperField: { flex: 1, minWidth: 0 },
  stepperInput: {
    fontSize: 21,
    height: 34,
    letterSpacing: -0.5,
    lineHeight: 26,
    paddingHorizontal: 0,
    paddingVertical: 0,
    textAlign: "center",
  },
  stepperWrapper: {
    borderRadius: 0,
    borderWidth: 0,
    minHeight: 34,
  },
  titleRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
  },
})
