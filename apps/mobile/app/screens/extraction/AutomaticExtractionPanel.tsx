import { useEffect, useState } from "react"
import { Pressable, StyleSheet, View, type StyleProp, type TextStyle } from "react-native"
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons"
import { useMMKVString } from "react-native-mmkv"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { TextField } from "@/components/TextField"
import { doseRange, doseStorageKey } from "@/services/extraction/dose"
import { extractionTimeline } from "@/services/extraction/extractionTimeline"
import type { ExtractionRecord } from "@/services/extraction/types"
import { useAppTheme } from "@/theme/context"
import { storage } from "@/utils/storage"

import { BrewingCurve } from "./BrewingCurve"
import { chartTime } from "./chartGeometry"
import { ExtractionHistoryModal } from "./ExtractionHistoryModal"
import { extractionLabels as labels } from "./extractionLabels"
import type { DeviceSession, SessionSnapshot } from "../../../modules/device-session/types"
import { DeviceCardMenu } from "../devices/DeviceCardMenu"
import { EquipmentControls } from "../devices/EquipmentControls"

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
  const t = korean ? labels.ko : labels.en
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
  const [presetsOpen, setPresetsOpen] = useState(false)
  const [temperatureOnly, setTemperatureOnly] = useState(false)
  const [savedFailedId, setSavedFailedId] = useState<string>()
  const [record, setRecord] = useState<ExtractionRecord>()
  const [dismissedId, dismissResult] = useMMKVString("espr.extraction.dismissedResult.v1", storage)
  const shot = state.automaticExtraction
  const currentRecord = record?.summary.id === shot?.id ? record : undefined
  const timeline = shot ? extractionTimeline(shot) : undefined
  const active = !!shot && !["completed", "fault"].includes(shot.phase)
  const showingShot = !!shot && (active || dismissedId !== shot.id)
  const showingSetup = !showingShot
  const machine = state.devices.find((d) => d.category === "machine" && d.registered && d.selected)
  const scale = state.devices.find((d) => d.category === "scale" && d.registered && d.selected)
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
  const targetTemperature =
    targetWire == null ? "—" : fahrenheit ? targetWire : Math.round((targetWire - 32) / 1.8)
  const weightText =
    scale?.state === "ready" && scale.weightGrams != null
      ? `${scale.weightGrams.toFixed(1)} g`
      : "— g"
  const canTare =
    !!session &&
    state.bluetoothState === "poweredOn" &&
    scale?.state === "ready" &&
    !scale.initializing &&
    !scale.commandPending &&
    !active &&
    !requesting
  const settingsAvailable = !!session && machine?.state === "ready" && !active && !requesting
  useEffect(() => {
    if (!settingsAvailable) {
      setSettingsOpen(false)
      setPresetsOpen(false)
    }
  }, [settingsAvailable])
  const connected =
    !!session &&
    state.bluetoothState === "poweredOn" &&
    !!machine &&
    machine.state === "ready" &&
    !!scale &&
    scale.state === "ready"
  const ready =
    connected &&
    !!machine &&
    !!scale &&
    [machine, scale].every((d) => d.state === "ready" && !d.initializing && !d.commandPending) &&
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
  const ratioText =
    Number.isFinite(Number(dose)) && Number(dose) > 0
      ? (Number(target) / Number(dose)).toFixed(1)
      : "—"
  const resultYield = shot ? (shot.finalGrams ?? shot.weightGrams) : 0
  const resultProgress =
    shot?.targetGrams && shot.targetGrams > 0
      ? Math.min(1, Math.max(0, resultYield / shot.targetGrams))
      : 0
  const resultFlow = active ? (scale?.flowGramsPerSecond ?? shot?.controlFlow) : shot?.controlFlow
  const resultActionDisabled =
    requesting || shot?.phase === "stopping" || shot?.phase === "settling"
  return (
    <>
      <View
        testID="automatic-page"
        style={styles.page}
        accessibilityElementsHidden={historyOpen || settingsOpen || presetsOpen}
        importantForAccessibility={
          historyOpen || settingsOpen || presetsOpen ? "no-hide-descendants" : "auto"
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
              style={styles.historyButton}
            >
              <Feather name="list" size={21} color={colors.text} />
            </Pressable>
            <DeviceCardMenu
              label={t.menu}
              items={[
                {
                  label: t.loadPreset,
                  icon: "folder",
                  disabled: !settingsAvailable,
                  onPress: () => {
                    setSettingsOpen(false)
                    setPresetsOpen(true)
                  },
                },
                {
                  label: t.machineSettings,
                  icon: "settings",
                  disabled: !settingsAvailable,
                  onPress: () => {
                    setPresetsOpen(false)
                    setTemperatureOnly(false)
                    setSettingsOpen(true)
                  },
                },
              ]}
            />
          </View>
        </View>

        <View style={[styles.readings, { backgroundColor: colors.surfaceMuted }]}>
          <View style={styles.reading}>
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
          <View style={[styles.readingDivider, { backgroundColor: colors.border }]} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${t.targetTemperature}: ${targetTemperature}°${temperatureUnit}`}
            accessibilityState={{ disabled: !settingsAvailable }}
            disabled={!settingsAvailable}
            hitSlop={8}
            onPress={() => {
              setTemperatureOnly(true)
              setSettingsOpen(true)
            }}
            style={styles.reading}
          >
            <Text
              text={t.targetTemperature}
              size="xxs"
              numberOfLines={1}
              style={{ color: colors.textDim }}
            />
            <View style={styles.readingValue}>
              <Text
                text={`${targetTemperature}°${temperatureUnit}`}
                preset="subheading"
                weight="semiBold"
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.7}
                style={{ color: settingsAvailable ? colors.tint : colors.text }}
              />
              {settingsAvailable && <Feather name="edit-2" size={11} color={colors.tint} />}
            </View>
          </Pressable>
          <View style={[styles.readingDivider, { backgroundColor: colors.border }]} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${t.tare}: ${weightText}`}
            accessibilityState={{ disabled: !canTare }}
            disabled={!canTare}
            hitSlop={8}
            onPress={() => void act(() => session!.scaleAction(scale!.id, "tare"), t.tareError)}
            style={styles.reading}
          >
            <Text text={t.scale} size="xxs" style={{ color: colors.textDim }} />
            <Text
              text={weightText}
              preset="subheading"
              weight="semiBold"
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
              style={{ color: canTare ? colors.tint : colors.text }}
            />
          </Pressable>
        </View>

        {connected || showingShot ? (
          showingSetup ? (
            <>
              <View style={styles.brewFields}>
                <View style={styles.field}>
                  <Text text={t.dose} size="xxs" style={{ color: colors.textDim }} />
                  <View style={[styles.stepper, { backgroundColor: colors.surfaceMuted }]}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t.decreaseDose}
                      disabled={requesting}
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
                      editable={!requesting}
                      keyboardType="decimal-pad"
                    />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t.increaseDose}
                      disabled={requesting}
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
                      disabled={requesting}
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
                      editable={!requesting}
                      keyboardType="decimal-pad"
                    />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t.increaseTarget}
                      disabled={requesting}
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
              <View style={styles.modes}>
                {(["hotExtraction", "onlyExtraction"] as const).map((value) => {
                  const selected = mode === value
                  return (
                    <Pressable
                      key={value}
                      accessibilityRole="radio"
                      accessibilityState={{
                        checked: selected,
                        disabled: requesting,
                      }}
                      disabled={requesting}
                      onPress={() => setMode(value)}
                      style={[
                        styles.mode,
                        {
                          backgroundColor: selected ? colors.tintInactive : colors.surfaceMuted,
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
                text={t.start}
                disabled={!ready || requesting}
                onPress={() => {
                  void act(() =>
                    session!.startAutomaticExtraction({
                      machineId: machine!.id,
                      scaleId: scale!.id,
                      machineModel: machine!.model,
                      scaleModel: scale!.model,
                      doseGrams: Number(dose),
                      targetGrams: Number(target),
                      mode,
                    }),
                  )
                }}
                LeftAccessory={(props) => (
                  <Feather name="play" size={16} color={colors.onTint} style={props.style} />
                )}
                style={styles.startButton}
              />
              <Text
                text={t.requirement}
                size="xxs"
                style={[styles.centered, { color: colors.textDim }]}
              />
            </>
          ) : (
            shot && (
              <View style={styles.result}>
                <View style={styles.resultHeader}>
                  <View style={styles.resultStatus}>
                    <Text
                      text={
                        shot.phase === "extracting" && timeline?.originMs === null
                          ? t.waitingForExtraction
                          : t.phases[shot.phase]
                      }
                      preset="bold"
                    />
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
                  {!active && shot.errorGrams != null && (
                    <Text
                      text={`${t.delta} ${shot.errorGrams >= 0 ? "+" : ""}${shot.errorGrams.toFixed(1)} g`}
                    />
                  )}
                  {!active && (
                    <Text size="xs" text={shot.learningApplied ? t.trained : t.excluded} />
                  )}
                  <Text
                    text={`${t.doseShort} ${shot.doseGrams?.toFixed(1) ?? "—"} g · ${t.targetShort} ${shot.targetGrams?.toFixed(1) ?? "—"} g`}
                    size="xs"
                  />
                  <Text text={`${t.prediction} ${shot.predictedFinalGrams?.toFixed(1) ?? "—"} g`} />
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
                  stopElapsedMs={shot.stopElapsedMs}
                  timeOriginMs={timeline?.originMs}
                />
              </View>
            )
          )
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
      {machine && session && (
        <EquipmentControls
          device={machine}
          session={session}
          korean={korean}
          locked={active}
          settingsOnly
          temperatureOnly={temperatureOnly}
          settingsOpen={settingsOpen}
          appointmentOpen={false}
          onCloseSettings={() => setSettingsOpen(false)}
          onCloseAppointment={() => {}}
          presetsOpen={presetsOpen}
          onClosePresets={() => setPresetsOpen(false)}
        />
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
  historyButton: { alignItems: "center", height: 40, justifyContent: "center", width: 40 },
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
    borderRadius: 14,
    flex: 1,
    flexDirection: "row",
    gap: 9,
    minWidth: 0,
    padding: 10,
  },
  modeHeat: { bottom: 0, position: "absolute", right: 0 },
  modeIcon: {
    alignItems: "center",
    borderRadius: 10,
    height: 32,
    justifyContent: "center",
    width: 32,
  },
  modeLabel: { flexShrink: 1, lineHeight: 15 },
  modes: { flexDirection: "row", gap: 8 },
  page: { gap: 16 },
  progressFill: { borderRadius: 2, height: "100%" },
  progressTrack: { borderRadius: 2, height: 4, overflow: "hidden" },
  ratio: { alignSelf: "flex-end", marginBottom: 13 },
  reading: {
    alignItems: "center",
    flex: 1,
    gap: 3,
    justifyContent: "center",
    minWidth: 0,
    paddingHorizontal: 2,
  },
  readingDivider: { alignSelf: "stretch", width: StyleSheet.hairlineWidth },
  readingValue: { alignItems: "center", flexDirection: "row", gap: 4 },
  readings: {
    borderRadius: 16,
    flexDirection: "row",
    paddingHorizontal: 4,
    paddingVertical: 10,
  },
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
  resultStatus: { flex: 1, gap: 2 },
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
