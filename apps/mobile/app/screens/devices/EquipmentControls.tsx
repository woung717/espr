import { useCallback, useEffect, useRef, useState } from "react"
import { Pressable, StyleSheet, Switch, View } from "react-native"
import { MaterialCommunityIcons } from "@expo/vector-icons"

import { AppSheet } from "@/components/AppSheet"
import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { sessionErrorCode } from "@/services/devices/SessionFailure"
import { isWeightDose, setDoseGrams } from "@/services/extraction/dose"
import { useAppTheme } from "@/theme/context"

import { AppointmentSettings } from "./equipment/AppointmentSettings"
import { en, ko, Choices, shouldRefreshMachine, styles } from "./equipment/controls"
import { ExtractionSettings } from "./equipment/ExtractionSettings"
import { MachinePresetList } from "./equipment/MachinePresetList"
import { PreheatSettings } from "./equipment/PreheatSettings"
import { PresetNameDialog } from "./equipment/PresetNameDialog"
import { TemperatureSettings } from "./equipment/TemperatureSettings"
import { useSettingsAutoSave } from "./equipment/useSettingsAutoSave"
import type { DeviceRecord, DeviceSession } from "../../../modules/device-session/types"

export function EquipmentControls({
  device,
  session,
  korean,
  locked,
  settingsOpen,
  temperatureOnly = false,
  settingsOnly = false,
  appointmentOpen,
  presetsOpen = false,
  onClosePresets,
  onCloseSettings,
  onCloseAppointment,
  onToast,
}: {
  device: DeviceRecord
  session: DeviceSession
  korean: boolean
  locked: boolean
  settingsOpen: boolean
  temperatureOnly?: boolean
  settingsOnly?: boolean
  appointmentOpen: boolean
  presetsOpen?: boolean
  onClosePresets?: () => void
  onCloseSettings: () => void
  onCloseAppointment: () => void
  onToast?: (message: string) => void
}) {
  const t = korean ? ko : en
  const { colors } = useAppTheme().theme
  const [pending, setPending] = useState(false)
  const [resettingTimer, setResettingTimer] = useState(false)
  const [preheatOpen, setPreheatOpen] = useState(false)
  const [presetDraft, setPresetDraft] = useState<{
    value: number
    unit: "celsius" | "fahrenheit"
  }>()
  const [presetName, setPresetName] = useState("")
  const [error, setError] = useState<string>()
  const [toast, setToast] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current)
      if (noticeTimer.current) clearTimeout(noticeTimer.current)
    },
    [],
  )
  useEffect(() => {
    if (!settingsOpen) setPresetDraft(undefined)
    if (settingsOpen || appointmentOpen || presetsOpen || preheatOpen) setError(undefined)
    else setToast(undefined)
  }, [settingsOpen, appointmentOpen, presetsOpen, preheatOpen])
  useEffect(() => {
    if (device.state !== "ready") setPreheatOpen(false)
  }, [device.state])
  const unavailable =
    pending || device.initializing || device.commandPending || device.state !== "ready"
  async function act(action: () => Promise<void>) {
    setError(undefined)
    setPending(true)
    try {
      await action()
      return true
    } catch (reason) {
      const code = sessionErrorCode(reason)
      setError(
        code === "invalidSetting" ? t.invalid : code === "stopUnconfirmed" ? t.check : t.error,
      )
      return false
    } finally {
      setPending(false)
    }
  }
  function notify(message: string) {
    setToast(message)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(undefined), 2200)
  }
  function useWeightAsDose() {
    const grams = device.weightGrams
    if (grams == null || !isWeightDose(grams)) return
    if (setDoseGrams(grams)) onToast?.(`${t.doseSet} · ${grams.toFixed(1)} g`)
  }
  const notifyNotice = useCallback((message: string) => {
    setNotice(message)
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => setNotice(undefined), 3200)
  }, [])
  const wasPreheating = useRef(device.preheating === true)
  useEffect(() => {
    if (wasPreheating.current && !device.preheating) {
      notifyNotice(device.preheatFailed ? t.preheatFailed : t.preheatDone)
    }
    wasPreheating.current = device.preheating === true
  }, [device.preheatFailed, device.preheating, notifyNotice, t.preheatDone, t.preheatFailed])
  async function save(action: () => Promise<void>, detail?: string) {
    if (!(await act(action))) return false
    notify(detail ? `${t.saved} · ${detail}` : t.saved)
    return true
  }
  const { autoSave, isSaving } = useSettingsAutoSave(save)
  const machine = device.category === "machine"
  const operationActive = device.operation != null && device.operation !== "idle"
  const runningMode =
    device.machineState === 1
      ? "hotExtraction"
      : device.machineState === 3
        ? "onlyExtraction"
        : device.machineState === 5
          ? "hotWater"
          : null
  const machineRunning = runningMode != null
  const preheatWire = device.preheatTemperature
    ? device.preheatTemperature.unit === "fahrenheit"
      ? device.preheatTemperature.value
      : Math.round(device.preheatTemperature.value * 1.8 + 32)
    : device.temperatureSettings?.presetWire
  const preheatValue =
    preheatWire == null
      ? null
      : device.temperatureUnit === "fahrenheit"
        ? preheatWire
        : Math.round((preheatWire - 32) / 1.8)
  const temperatureSymbol = device.temperatureUnit === "fahrenheit" ? "F" : "C"
  const preheatRunning = device.preheating === true && runningMode === "hotExtraction"
  const preheatRestoring = device.preheating === true && !preheatRunning
  const preheatDisabled = preheatRunning
    ? !!unavailable
    : preheatRestoring ||
      !!unavailable ||
      machineRunning ||
      operationActive ||
      locked ||
      !device.temperatureSettings
  const preheatLabel = preheatRunning
    ? t.stopPreheat
    : preheatRestoring
      ? t.preheatRestoring
      : t.preheat
  const timerActive =
    !machine &&
    !resettingTimer &&
    (device.timerRunning === true || device.timerPaused === true || (device.timerSeconds ?? 0) > 0)
  const weightText = device.weightGrams != null ? `${device.weightGrams.toFixed(1)} g` : "—"
  const weightCanSetDose = device.weightGrams != null && isWeightDose(device.weightGrams)
  const timerLabel = device.timerSource === "app" ? t.appTimer : t.timer
  const timerText = `${(resettingTimer ? 0 : (device.timerSeconds ?? 0)).toFixed(1)} s`
  const latest = useRef(device)
  latest.current = device
  useEffect(() => {
    if (!machine || device.state !== "ready" || (settingsOnly && !settingsOpen)) return
    const timer = setInterval(() => {
      const current = latest.current
      if (shouldRefreshMachine(current, performance.now()))
        void session.refreshMachine(current.id).catch(() => {})
    }, 3000)
    return () => clearInterval(timer)
  }, [machine, device.id, device.state, session, settingsOnly, settingsOpen])
  const formProps = {
    device,
    session,
    t,
    error,
    pending,
    unavailable: isSaving ? device.state !== "ready" : unavailable,
    locked,
    act,
    save,
    autoSave,
    autoSaving: isSaving,
  }
  return (
    <View style={styles.column}>
      {!settingsOnly && error && (
        <Text text={error} accessibilityRole="alert" style={{ color: colors.error }} />
      )}
      {!settingsOnly && device.operation === "checkDevice" && (
        <Text text={t.check} accessibilityRole="alert" style={{ color: colors.error }} />
      )}
      {machine && device.state === "ready" && (
        <>
          {!settingsOnly && (
            <>
              <View style={machineStyles.actions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    preheatRunning
                      ? t.stopPreheat
                      : preheatRestoring
                        ? t.preheatRestoring
                        : notice
                          ? `${t.preheat}: ${notice}`
                          : `${t.preheat}: ${t.preheatTemperature} ${preheatValue ?? "—"} °${temperatureSymbol}`
                  }
                  accessibilityState={{ disabled: preheatDisabled }}
                  disabled={preheatDisabled}
                  onPress={() => {
                    if (preheatRunning) {
                      void act(() => session.stopOperation(device.id))
                    } else if (!preheatRestoring) setPreheatOpen(true)
                  }}
                  style={[
                    machineStyles.action,
                    preheatRunning
                      ? { backgroundColor: colors.errorBackground, borderColor: colors.error }
                      : { backgroundColor: colors.surfaceMuted, borderColor: colors.border },
                    preheatDisabled && machineStyles.disabled,
                  ]}
                >
                  <View style={machineStyles.preheatIcon}>
                    <MaterialCommunityIcons
                      name={preheatRunning ? "stop-circle-outline" : "fire"}
                      size={20}
                      color={preheatRunning ? colors.error : colors.textDim}
                    />
                  </View>
                  <Text
                    text={preheatLabel}
                    size="xxs"
                    style={[
                      machineStyles.actionLabel,
                      { color: preheatRunning ? colors.error : colors.text },
                    ]}
                  />
                  {notice && !preheatRunning && !preheatRestoring && (
                    <Text
                      text={notice}
                      size="xxs"
                      style={[machineStyles.preheatValue, { color: colors.success }]}
                    />
                  )}
                </Pressable>
                {(
                  [
                    ["hotWater", t.water, "thermometer"],
                    ["onlyExtraction", t.extract, "coffee-maker"],
                    ["hotExtraction", t.start, "coffee-maker"],
                  ] as const
                ).map(([mode, label, icon]) => {
                  const active =
                    runningMode === mode && !(preheatRunning && mode === "hotExtraction")
                  const actionColor = active
                    ? colors.error
                    : mode === "hotExtraction"
                      ? colors.tint
                      : mode === "hotWater"
                        ? colors.heat
                        : colors.success
                  const actionBackground = active
                    ? colors.errorBackground
                    : mode === "hotExtraction"
                      ? colors.tintInactive
                      : mode === "hotWater"
                        ? colors.heatBackground
                        : colors.successBackground
                  const disabled =
                    !!unavailable || (!active && (machineRunning || operationActive || locked))
                  return (
                    <Pressable
                      key={mode}
                      accessibilityRole="button"
                      accessibilityLabel={active ? t.stop : label}
                      accessibilityState={{ disabled }}
                      disabled={disabled}
                      onPress={() => {
                        void act(() =>
                          active
                            ? session.stopOperation(device.id)
                            : session.startOperation(device.id, mode),
                        )
                      }}
                      style={[
                        machineStyles.action,
                        {
                          borderColor: active ? colors.error : `${actionColor}55`,
                          backgroundColor: actionBackground,
                        },
                        disabled && machineStyles.disabled,
                      ]}
                    >
                      <View style={machineStyles.icon}>
                        <MaterialCommunityIcons
                          name={active ? "stop-circle-outline" : icon}
                          size={!active && mode === "hotWater" ? 24 : 22}
                          color={actionColor}
                        />
                        {mode === "hotExtraction" && !active && (
                          <MaterialCommunityIcons
                            name="thermometer"
                            size={16}
                            color={actionColor}
                            style={machineStyles.heat}
                          />
                        )}
                      </View>
                      <Text
                        text={active ? t.stop : t.actionLabels[mode]}
                        size="xxs"
                        style={[machineStyles.actionLabel, { color: actionColor }]}
                      />
                    </Pressable>
                  )
                })}
              </View>
            </>
          )}
          {settingsOpen && (
            <AppSheet
              title={temperatureOnly ? t.temperature : t.machineSettings}
              onClose={() => {
                if (presetDraft) {
                  if (!pending) setPresetDraft(undefined)
                } else onCloseSettings()
              }}
              overlay={
                presetDraft && (
                  <PresetNameDialog
                    t={t}
                    error={error}
                    name={presetName}
                    pending={pending || isSaving}
                    onChange={setPresetName}
                    onCancel={() => {
                      if (!pending) setPresetDraft(undefined)
                    }}
                    onSave={() => {
                      void save(
                        () =>
                          session.savePreset(
                            device.id,
                            presetName.trim(),
                            presetDraft.value,
                            presetDraft.unit,
                          ),
                        `${t.savePreset}: ${presetName.trim()}`,
                      ).then((saved) => {
                        if (saved) {
                          setPresetDraft(undefined)
                          setPresetName("")
                        }
                      })
                    }}
                  />
                )
              }
              error={presetDraft ? undefined : error}
              toast={toast}
            >
              <TemperatureSettings
                {...formProps}
                presetsEnabled={!temperatureOnly}
                onSavePreset={(value, unit) => {
                  setPresetName("")
                  setPresetDraft({ value, unit })
                }}
              >
                {!temperatureOnly && (
                  <>
                    <ExtractionSettings {...formProps} />
                  </>
                )}
              </TemperatureSettings>
            </AppSheet>
          )}
          {preheatOpen && (
            <AppSheet
              title={t.preheat}
              onClose={() => {
                if (!pending) setPreheatOpen(false)
              }}
              disabled={pending}
              error={error}
              toast={toast}
            >
              <PreheatSettings
                device={device}
                t={t}
                pending={pending}
                unavailable={unavailable}
                locked={locked}
                onStart={(value, unit) => {
                  void act(() => session.startPreheat(device.id, value, unit)).then((started) => {
                    if (!started) return
                    setNotice(undefined)
                    setPreheatOpen(false)
                  })
                }}
              />
            </AppSheet>
          )}
          {presetsOpen && (
            <AppSheet
              title={t.loadPreset}
              onClose={() => {
                if (!pending) onClosePresets?.()
              }}
              disabled={pending}
              error={error}
              toast={toast}
            >
              <MachinePresetList
                presets={device.presets ?? []}
                t={t}
                disabled={!!unavailable || locked || isSaving || operationActive || machineRunning}
                onApply={(presetId) => {
                  const name = device.presets?.find((preset) => preset.id === presetId)?.name ?? ""
                  void save(
                    () => session.applyPreset(device.id, presetId),
                    `${t.loadPreset}: ${name}`,
                  ).then((applied) => {
                    if (applied) onClosePresets?.()
                  })
                }}
                onRemove={(presetId) => {
                  void act(() => session.removePreset(device.id, presetId))
                }}
              />
            </AppSheet>
          )}
          {appointmentOpen && (
            <AppSheet
              title={t.appointment}
              headerActions={
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t.sync}
                  accessibilityState={{ disabled: unavailable }}
                  disabled={unavailable}
                  hitSlop={8}
                  onPress={() => {
                    void act(async () => {
                      const synchronizedAt = new Date()
                      await session.syncClock(device.id, synchronizedAt)
                      notify(
                        `${t.synced} · ${synchronizedAt.toLocaleString(korean ? "ko-KR" : "en-US")}`,
                      )
                    })
                  }}
                  style={[modalStyles.headerAction, { borderColor: colors.border }]}
                >
                  <MaterialCommunityIcons name="update" size={24} color={colors.text} />
                </Pressable>
              }
              onClose={onCloseAppointment}
              error={error}
              toast={toast}
            >
              <AppointmentSettings {...formProps} />
            </AppSheet>
          )}
        </>
      )}
      {!machine && device.state === "ready" && (
        <>
          <View style={scaleStyles.readingRow}>
            <View style={scaleStyles.reading}>
              <MaterialCommunityIcons name="scale" size={22} color={colors.textDim} />
              {weightCanSetDose ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${t.weight} ${weightText}`}
                  accessibilityHint={t.setDose}
                  accessibilityState={{ disabled: unavailable }}
                  disabled={unavailable}
                  hitSlop={8}
                  onPress={useWeightAsDose}
                >
                  <Text
                    text={weightText}
                    preset="heading"
                    style={[
                      scaleStyles.readingValue,
                      scaleStyles.editableWeight,
                      { borderBottomColor: colors.textDim },
                    ]}
                  />
                </Pressable>
              ) : (
                <Text
                  text={weightText}
                  preset="heading"
                  accessibilityLabel={`${t.weight} ${weightText}`}
                  style={scaleStyles.readingValue}
                />
              )}
            </View>
            <Button
              style={scaleStyles.button}
              text={t.tare}
              disabled={unavailable}
              onPress={() => {
                void act(() => session.scaleAction(device.id, "tare"))
              }}
            />
          </View>
          {device.timerMode === true && (
            <View style={scaleStyles.readingRow}>
              <View style={scaleStyles.reading}>
                <MaterialCommunityIcons name="timer-outline" size={22} color={colors.textDim} />
                <Pressable
                  accessibilityRole={timerActive ? "button" : undefined}
                  accessibilityLabel={`${timerActive ? t.timerResetStop : timerLabel} ${timerText}`}
                  accessibilityState={{ disabled: !timerActive || !!unavailable }}
                  disabled={!timerActive || !!unavailable}
                  hitSlop={8}
                  style={scaleStyles.readingValue}
                  onPress={() => {
                    setResettingTimer(true)
                    void act(async () => {
                      if (!device.timerPaused && device.timerRunning !== false)
                        await session.scaleAction(device.id, "pauseTimer")
                      await session.scaleAction(device.id, "resetTimer")
                    }).finally(() => setResettingTimer(false))
                  }}
                >
                  <Text
                    text={timerText}
                    preset="heading"
                    style={
                      timerActive
                        ? [scaleStyles.editableTimer, { borderBottomColor: colors.textDim }]
                        : undefined
                    }
                  />
                </Pressable>
              </View>
              <View style={styles.row}>
                {timerActive ? (
                  <>
                    <Button
                      style={scaleStyles.button}
                      text={device.timerPaused ? t.timerResume : t.timerStop}
                      disabled={unavailable}
                      onPress={() => {
                        void act(() =>
                          session.scaleAction(
                            device.id,
                            device.timerPaused ? "startTimer" : "pauseTimer",
                          ),
                        )
                      }}
                    />
                  </>
                ) : (
                  <Button
                    style={scaleStyles.button}
                    text={t.timerStart}
                    disabled={unavailable}
                    onPress={() => {
                      void act(() => session.scaleAction(device.id, "startTimer"))
                    }}
                  />
                )}
              </View>
            </View>
          )}
          {device.model === "OLD_DOUBLE" && (
            <>
              <Choices
                label={t.sensor}
                values={t.sensors}
                selected={device.sensor ? ["total", "down", "up"].indexOf(device.sensor) : -1}
                disabled={pending}
                onSelect={(index) => {
                  void act(() =>
                    session.selectSensor(device.id, (["total", "down", "up"] as const)[index]),
                  )
                }}
              />
              {!device.sensor && <Text text={t.waiting} />}
            </>
          )}
          <View style={scaleStyles.toggleRow}>
            <View style={scaleStyles.toggleText}>
              <Text text={t.timerMode} />
              <Text text={t.timerModeHint} style={{ color: colors.textDim }} />
            </View>
            <Switch
              accessibilityLabel={t.timerMode}
              disabled={pending || device.initializing}
              ios_backgroundColor={colors.palette.neutral400}
              onValueChange={(enabled) => {
                void act(() => session.setScaleTimerMode(device.id, enabled))
              }}
              thumbColor="#FFFFFF"
              trackColor={{ false: colors.palette.neutral400, true: colors.success }}
              value={device.timerMode === true}
            />
          </View>
        </>
      )}
    </View>
  )
}

const machineStyles = StyleSheet.create({
  action: {
    alignItems: "center",
    aspectRatio: 1,
    borderRadius: 16,
    borderWidth: 1,
    flex: 1,
    gap: 1,
    justifyContent: "center",
    minWidth: 0,
  },
  actionLabel: { lineHeight: 15, textAlign: "center" },
  actions: { flexDirection: "row", gap: 8, justifyContent: "space-evenly" },
  disabled: { opacity: 0.4 },
  heat: { bottom: 0, position: "absolute", right: 0 },
  icon: { alignItems: "center", borderRadius: 10, height: 32, justifyContent: "center", width: 32 },
  preheatIcon: {
    alignItems: "center",
    height: 24,
    justifyContent: "center",
    width: 24,
  },
  preheatValue: { fontSize: 10, lineHeight: 12 },
})

const scaleStyles = StyleSheet.create({
  button: { minHeight: 44, paddingVertical: 6 },
  editableTimer: { borderBottomWidth: 1, borderStyle: "dotted", paddingBottom: 2 },
  editableWeight: { borderBottomWidth: 1, borderStyle: "dotted", paddingBottom: 2 },
  reading: { alignItems: "center", flexDirection: "row", flexShrink: 1, gap: 8 },
  readingRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
  },
  readingValue: { flexShrink: 1 },
  toggleRow: { alignItems: "center", flexDirection: "row", gap: 12 },
  toggleText: { flex: 1, gap: 4 },
})

const modalStyles = StyleSheet.create({
  headerAction: {
    alignItems: "center",
    borderRadius: 8,
    borderWidth: 1,
    height: 40,
    justifyContent: "center",
    width: 40,
  },
})
