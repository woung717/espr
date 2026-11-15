import { useEffect, useRef, useState, type ReactNode } from "react"
import { Modal, Pressable, ScrollView, StyleSheet, Switch, View } from "react-native"
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { Button } from "@/components/Button"
import { SwipeDownPanel } from "@/components/SwipeDownSheet"
import { Text } from "@/components/Text"
import { sessionErrorCode } from "@/services/devices/SessionFailure"
import { useAppTheme } from "@/theme/context"

import { AppointmentSettings } from "./equipment/AppointmentSettings"
import { en, ko, Choices, shouldRefreshMachine, styles } from "./equipment/controls"
import { ExtractionSettings } from "./equipment/ExtractionSettings"
import { TemperatureSettings } from "./equipment/TemperatureSettings"
import { useSettingsAutoSave } from "./equipment/useSettingsAutoSave"
import type { DeviceRecord, DeviceSession } from "../../../modules/device-session/types"

function Sheet({
  title,
  closeLabel,
  onClose,
  error,
  toast,
  children,
  headerActions,
}: {
  title: string
  closeLabel: string
  onClose: () => void
  error?: string
  toast?: string
  children: ReactNode
  headerActions?: ReactNode
}) {
  const { colors } = useAppTheme().theme
  const insets = useSafeAreaInsets()
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={modalStyles.backdrop}>
        <Pressable
          accessible={false}
          onPress={onClose}
          style={[modalStyles.scrim, { backgroundColor: colors.scrim }]}
        />
        <SwipeDownPanel
          onClose={onClose}
          handleColor={colors.border}
          style={[
            modalStyles.panel,
            {
              backgroundColor: colors.background,
              paddingBottom: Math.max(32, 24 + insets.bottom),
            },
          ]}
        >
          <View style={modalStyles.header}>
            <Text text={title} preset="subheading" />
            <View style={styles.row}>
              {headerActions}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={closeLabel}
                hitSlop={8}
                onPress={onClose}
                style={[modalStyles.close, { borderColor: colors.border }]}
              >
                <Feather name="x" size={22} color={colors.text} />
              </Pressable>
            </View>
          </View>
          <ScrollView
            contentContainerStyle={modalStyles.content}
            keyboardShouldPersistTaps="handled"
          >
            {error && (
              <Text text={error} accessibilityRole="alert" style={{ color: colors.error }} />
            )}
            {children}
          </ScrollView>
        </SwipeDownPanel>
        {toast && (
          <View
            pointerEvents="none"
            style={[
              modalStyles.toast,
              { backgroundColor: colors.tint, bottom: Math.max(40, 32 + insets.bottom) },
            ]}
          >
            <Text text={toast} accessibilityRole="alert" style={{ color: colors.background }} />
          </View>
        )}
      </View>
    </Modal>
  )
}

export function EquipmentControls({
  device,
  session,
  korean,
  locked,
  settingsOpen,
  temperatureOnly = false,
  settingsOnly = false,
  appointmentOpen,
  onCloseSettings,
  onCloseAppointment,
}: {
  device: DeviceRecord
  session: DeviceSession
  korean: boolean
  locked: boolean
  settingsOpen: boolean
  temperatureOnly?: boolean
  settingsOnly?: boolean
  appointmentOpen: boolean
  onCloseSettings: () => void
  onCloseAppointment: () => void
}) {
  const t = korean ? ko : en
  const { colors } = useAppTheme().theme
  const [pending, setPending] = useState(false)
  const [resettingTimer, setResettingTimer] = useState(false)
  const [presetsOpen, setPresetsOpen] = useState(false)
  const [error, setError] = useState<string>()
  const [toast, setToast] = useState<string>()
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current)
    },
    [],
  )
  useEffect(() => {
    if (!settingsOpen) setPresetsOpen(false)
    if (settingsOpen || appointmentOpen) setError(undefined)
    else setToast(undefined)
  }, [settingsOpen, appointmentOpen])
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
  async function save(action: () => Promise<void>, detail?: string) {
    if (!(await act(action))) return false
    setToast(detail ? `${t.saved} · ${detail}` : t.saved)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(undefined), 2200)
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
  const timerActive =
    !machine &&
    !resettingTimer &&
    (device.timerRunning === true || device.timerPaused === true || (device.timerSeconds ?? 0) > 0)
  const weightText = device.weightGrams != null ? `${device.weightGrams.toFixed(1)} g` : "—"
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
            <View style={machineStyles.actions}>
              {(
                [
                  ["hotExtraction", t.start, "coffee-maker"],
                  ["hotWater", t.water, "thermometer"],
                  ["onlyExtraction", t.extract, "coffee-maker"],
                ] as const
              ).map(([mode, label, icon]) => {
                const active = runningMode === mode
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
                        size={!active && mode === "hotWater" ? 28 : 25}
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
                      size="xs"
                      style={[
                        { color: actionColor },
                        !korean && mode === "hotExtraction" && machineStyles.compactLabel,
                      ]}
                    />
                  </Pressable>
                )
              })}
            </View>
          )}
          {settingsOpen && (
            <Sheet
              title={temperatureOnly ? t.temperature : t.machineSettings}
              headerActions={
                !temperatureOnly && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t.loadPreset}
                    accessibilityState={{ expanded: presetsOpen, disabled: pending }}
                    disabled={pending}
                    hitSlop={8}
                    onPress={() => setPresetsOpen((open) => !open)}
                    style={[modalStyles.close, { borderColor: colors.border }]}
                  >
                    <Feather name="folder" size={22} color={colors.text} />
                  </Pressable>
                )
              }
              closeLabel={t.close}
              onClose={onCloseSettings}
              error={error}
              toast={toast}
            >
              <TemperatureSettings
                {...formProps}
                presetsEnabled={!temperatureOnly}
                presetsOpen={presetsOpen}
                onClosePresets={() => setPresetsOpen(false)}
              >
                {!temperatureOnly && (
                  <>
                    <ExtractionSettings {...formProps} />
                    <Button
                      text={t.sync}
                      disabled={unavailable}
                      onPress={() => {
                        void act(() => session.syncClock(device.id))
                      }}
                    />
                    {device.clockSyncedAt && (
                      <Text
                        text={`${t.synced} · ${new Date(device.clockSyncedAt).toLocaleString(korean ? "ko-KR" : "en-US")}`}
                      />
                    )}
                  </>
                )}
              </TemperatureSettings>
            </Sheet>
          )}
          {appointmentOpen && (
            <Sheet
              title={t.appointment}
              closeLabel={t.close}
              onClose={onCloseAppointment}
              error={error}
              toast={toast}
            >
              <AppointmentSettings {...formProps} />
            </Sheet>
          )}
        </>
      )}
      {!machine && device.state === "ready" && (
        <>
          <View style={scaleStyles.readingRow}>
            <View
              accessible
              accessibilityLabel={`${t.weight} ${weightText}`}
              style={scaleStyles.reading}
            >
              <MaterialCommunityIcons name="scale" size={22} color={colors.textDim} />
              <Text text={weightText} preset="heading" style={scaleStyles.readingValue} />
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
    borderRadius: 16,
    borderWidth: 1,
    flex: 1,
    gap: 2,
    height: 88,
    justifyContent: "center",
    minWidth: 68,
  },
  actions: { flexDirection: "row", gap: 8, justifyContent: "space-evenly" },
  compactLabel: { fontSize: 11 },
  disabled: { opacity: 0.4 },
  heat: { bottom: 0, position: "absolute", right: 0 },
  icon: { alignItems: "center", borderRadius: 12, height: 38, justifyContent: "center", width: 38 },
})

const scaleStyles = StyleSheet.create({
  button: { minHeight: 44, paddingVertical: 6 },
  editableTimer: { borderBottomWidth: 1, borderStyle: "dotted", paddingBottom: 2 },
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
  backdrop: {
    flex: 1,
    justifyContent: "flex-end",
  },
  close: {
    alignItems: "center",
    borderRadius: 8,
    borderWidth: 1,
    height: 40,
    justifyContent: "center",
    width: 40,
  },
  content: { gap: 16, paddingBottom: 32 },
  header: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    marginBottom: 16,
  },
  panel: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: "88%",
    paddingHorizontal: 24,
    paddingTop: 20,
  },
  scrim: { flex: 1, opacity: 0.45 },
  toast: {
    alignItems: "center",
    borderRadius: 12,
    left: 24,
    paddingHorizontal: 16,
    paddingVertical: 12,
    position: "absolute",
    right: 24,
  },
})
