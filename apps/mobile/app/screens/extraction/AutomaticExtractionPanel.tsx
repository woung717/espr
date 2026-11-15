import { useEffect, useState } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons"
import { useMMKVString } from "react-native-mmkv"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { TextField } from "@/components/TextField"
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
}: {
  session: DeviceSession | null
  state: SessionSnapshot
  korean: boolean
  onConnect: () => void
}) {
  const { colors } = useAppTheme().theme
  const t = korean ? labels.ko : labels.en
  const [savedDose, saveDose] = useMMKVString("espr.extraction.dose.v1", storage)
  const initialDose =
    savedDose != null && Number(savedDose) >= 1 && Number(savedDose) <= 40
      ? Number(savedDose).toFixed(1)
      : "18.0"
  const [dose, setDose] = useState(initialDose)
  const [target, setTarget] = useState((Number(initialDose) * 2).toFixed(1))
  const changeDose = (value: string) => {
    const normalized = value.replace(",", ".")
    setDose(normalized)
    if (
      Number.isFinite(Number(normalized)) &&
      Number(normalized) >= 1 &&
      Number(normalized) <= 40
    ) {
      saveDose(normalized)
      setTarget((Number(normalized) * 2).toFixed(1))
    }
  }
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
  return (
    <>
      <View
        style={[styles.panel, { backgroundColor: colors.surface, borderColor: colors.border }]}
        accessibilityElementsHidden={historyOpen || settingsOpen || presetsOpen}
        importantForAccessibility={
          historyOpen || settingsOpen || presetsOpen ? "no-hide-descendants" : "auto"
        }
      >
        <View style={styles.header}>
          <View style={styles.headerTitle}>
            <Text text={t.title} preset="subheading" />
            <View style={styles.headerReadings}>
              <View style={styles.headerMetric}>
                <Feather name="thermometer" size={12} color={colors.textDim} />
                <Text
                  text={`${temperatureText}°${temperatureUnit}`}
                  size="xs"
                  style={{ color: colors.textDim }}
                />
                <Text text="/" size="xs" style={{ color: colors.textDim }} />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${t.targetTemperature}: ${targetTemperature}°${temperatureUnit}`}
                  accessibilityState={{ disabled: !settingsAvailable }}
                  disabled={!settingsAvailable}
                  hitSlop={8}
                  style={styles.headerMetric}
                  onPress={() => {
                    setTemperatureOnly(true)
                    setSettingsOpen(true)
                  }}
                >
                  <MaterialCommunityIcons
                    name="thermometer-check"
                    size={13}
                    color={colors.textDim}
                  />
                  <Text
                    text={`${targetTemperature}°${temperatureUnit}`}
                    size="xs"
                    style={[
                      { color: colors.textDim, borderBottomColor: colors.textDim },
                      settingsAvailable && styles.editableReading,
                    ]}
                  />
                </Pressable>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${t.tare}: ${weightText}`}
                accessibilityState={{ disabled: !canTare }}
                disabled={!canTare}
                hitSlop={8}
                style={styles.headerMetric}
                onPress={() => void act(() => session!.scaleAction(scale!.id, "tare"), t.tareError)}
              >
                <MaterialCommunityIcons name="scale" size={13} color={colors.textDim} />
                <Text
                  text={weightText}
                  size="xs"
                  style={[
                    { color: colors.textDim, borderBottomColor: colors.textDim },
                    canTare && styles.editableReading,
                  ]}
                />
              </Pressable>
            </View>
          </View>
          <View style={styles.headerActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.history}
              hitSlop={8}
              onPress={() => setHistoryOpen(true)}
              style={styles.historyButton}
            >
              <Feather name="list" size={22} color={colors.text} />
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
        {connected || showingShot ? (
          <>
            {showingSetup && (
              <>
                <View style={styles.inputRow}>
                  <TextField
                    containerStyle={styles.inputColumn}
                    LabelTextProps={{ style: styles.setupLabel }}
                    style={styles.setupInput}
                    label={korean ? "원두 투입량 (g)" : "Dose (g)"}
                    value={dose}
                    onChangeText={changeDose}
                    editable={!requesting}
                    keyboardType="decimal-pad"
                  />
                  <Text text=":" size="md" style={styles.colon} />
                  <TextField
                    containerStyle={styles.inputColumn}
                    LabelTextProps={{ style: styles.setupLabel }}
                    style={styles.setupInput}
                    label={t.target}
                    value={target}
                    onChangeText={(value) => setTarget(value.replace(",", "."))}
                    editable={!active && !requesting}
                    keyboardType="decimal-pad"
                  />
                </View>
                <View style={styles.modes}>
                  {(["hotExtraction", "onlyExtraction"] as const).map((value) => (
                    <Pressable
                      key={value}
                      accessibilityRole="radio"
                      accessibilityState={{
                        checked: mode === value,
                        disabled: active || requesting,
                      }}
                      disabled={active || requesting}
                      onPress={() => setMode(value)}
                      style={[
                        styles.mode,
                        {
                          borderColor: mode === value ? colors.tint : colors.border,
                          backgroundColor:
                            mode === value ? colors.tintInactive : colors.surfaceMuted,
                        },
                      ]}
                    >
                      <Text
                        text={value === "onlyExtraction" ? t.brew : t.heated}
                        size="xs"
                        style={{ color: mode === value ? colors.tint : colors.textDim }}
                      />
                    </Pressable>
                  ))}
                </View>
              </>
            )}
            {!active && showingSetup ? (
              <>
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
                />
              </>
            ) : null}
            {showingShot && shot && (
              <View style={[styles.result, { borderColor: colors.border }]}>
                <View style={styles.resultHeader}>
                  <View style={styles.status}>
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
                    accessibilityState={{
                      disabled:
                        requesting || shot.phase === "stopping" || shot.phase === "settling",
                    }}
                    disabled={requesting || shot.phase === "stopping" || shot.phase === "settling"}
                    onPress={() => {
                      if (active) void act(() => session!.stopAutomaticExtraction())
                      else {
                        dismissResult(shot.id)
                        setError(undefined)
                      }
                    }}
                    style={styles.resultAction}
                  >
                    <Feather
                      name={active ? "stop-circle" : "corner-up-left"}
                      size={26}
                      color={
                        requesting || shot.phase === "stopping" || shot.phase === "settling"
                          ? colors.textDim
                          : active
                            ? colors.error
                            : colors.text
                      }
                    />
                  </Pressable>
                </View>
                <View style={styles.liveNumbers}>
                  <View style={styles.metric}>
                    <Text text="Yield" size="xs" />
                    <Text
                      testID="automatic-yield"
                      text={`${(shot.finalGrams ?? shot.weightGrams).toFixed(1)} g`}
                      preset="heading"
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.7}
                      style={styles.liveValue}
                    />
                  </View>
                  <View style={styles.metric}>
                    <Text text="Flow" size="xs" />
                    <Text
                      testID="automatic-flow"
                      text={`${(active ? (scale?.flowGramsPerSecond ?? shot.controlFlow) : shot.controlFlow)?.toFixed(1) ?? "—"} g/s`}
                      preset="heading"
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.7}
                      style={styles.liveValue}
                    />
                  </View>
                </View>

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
                {!active && <Text size="xs" text={shot.learningApplied ? t.trained : t.excluded} />}
                <Text
                  text={`${korean ? "투입량" : "Dose"} ${shot.doseGrams?.toFixed(1) ?? "—"} g · ${t.target} ${shot.targetGrams?.toFixed(1) ?? "—"} g`}
                  size="xs"
                />
                <Text text={`${t.prediction} ${shot.predictedFinalGrams?.toFixed(1) ?? "—"} g`} />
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
            )}
            {showingSetup && (
              <Text size="xs" text={t.requirement} style={{ color: colors.textDim }} />
            )}
            {active && <Text size="xs" text={t.foreground} style={{ color: colors.textDim }} />}
            {error && (
              <Text text={error} accessibilityRole="alert" style={{ color: colors.error }} />
            )}
          </>
        ) : (
          <View
            testID="automatic-connection-placeholder"
            style={[styles.connectionPlaceholder, { borderColor: colors.border }]}
          >
            <Feather name="bluetooth" size={32} color={colors.tint} />
            <Text text={t.connectionRequired} preset="bold" style={styles.centered} />
            <Text text={t.connectBoth} style={[styles.centered, { color: colors.textDim }]} />
            <Button text={t.connectDevices} onPress={onConnect} />
          </View>
        )}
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
  centered: { textAlign: "center" },
  colon: { alignSelf: "flex-end", height: 48, lineHeight: 48 },
  connectionPlaceholder: {
    alignItems: "center",
    borderRadius: 22,
    borderWidth: 1,
    gap: 16,
    padding: 28,
  },
  editableReading: { borderBottomWidth: 1, borderStyle: "dotted" },
  header: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
  headerActions: { alignItems: "center", flexDirection: "row", gap: 4 },
  headerMetric: { alignItems: "center", flexDirection: "row", gap: 3 },
  headerReadings: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 10 },
  headerTitle: {
    alignItems: "flex-start",
    flex: 1,
    gap: 6,
  },
  historyButton: { alignItems: "center", height: 40, justifyContent: "center", width: 40 },
  inputColumn: { flex: 1, minWidth: 0 },
  inputRow: { alignItems: "center", flexDirection: "row", gap: 10 },
  liveNumbers: { flexDirection: "row", gap: 16 },
  liveValue: { fontSize: 28, letterSpacing: -1, lineHeight: 36 },
  metric: { flex: 1, gap: 4 },
  mode: { alignItems: "center", borderRadius: 12, borderWidth: 1, flex: 1, padding: 12 },
  modes: { flexDirection: "row", gap: 8 },
  panel: { borderRadius: 24, borderWidth: 1, gap: 18, padding: 16 },
  result: { borderRadius: 22, borderWidth: 1, gap: 10, padding: 16 },
  resultAction: { alignItems: "center", height: 44, justifyContent: "center", width: 44 },
  resultHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
  },
  setupInput: { fontSize: 22, textAlign: "center" },
  setupLabel: { fontSize: 12, lineHeight: 18, minHeight: 18 },
  status: { flex: 1 },
})
