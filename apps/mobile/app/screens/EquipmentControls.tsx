import { useEffect, useRef, useState, type ReactNode } from "react"
import { Modal, Pressable, ScrollView, StyleSheet, Switch, View } from "react-native"
import type { PcmMode } from "@espr/happygo-ble"
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { sessionErrorCode } from "@/services/devices/SessionFailure"
import { useAppTheme } from "@/theme/context"

import { AppointmentSettings } from "./equipment/AppointmentSettings"
import { en, ko, Choices, shouldRefreshMachine, styles } from "./equipment/controls"
import { ExtractionSettings } from "./equipment/ExtractionSettings"
import { TemperatureSettings } from "./equipment/TemperatureSettings"
import type { DeviceRecord, DeviceSession } from "../../modules/device-session/types"

function Sheet({
  title,
  closeLabel,
  onClose,
  error,
  toast,
  children,
}: {
  title: string
  closeLabel: string
  onClose: () => void
  error?: string
  toast?: string
  children: ReactNode
}) {
  const { colors } = useAppTheme().theme
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={modalStyles.backdrop}>
        <Pressable
          accessible={false}
          onPress={onClose}
          style={[modalStyles.scrim, { backgroundColor: colors.palette.neutral900 }]}
        />
        <View style={[modalStyles.panel, { backgroundColor: colors.background }]}>
          <View style={modalStyles.header}>
            <Text text={title} preset="subheading" />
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
          <ScrollView
            contentContainerStyle={modalStyles.content}
            keyboardShouldPersistTaps="handled"
          >
            {error && (
              <Text text={error} accessibilityRole="alert" style={{ color: colors.error }} />
            )}
            {children}
          </ScrollView>
        </View>
        {toast && (
          <View pointerEvents="none" style={[modalStyles.toast, { backgroundColor: colors.tint }]}>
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
  appointmentOpen,
  onCloseSettings,
  onCloseAppointment,
}: {
  device: DeviceRecord
  session: DeviceSession
  korean: boolean
  locked: boolean
  settingsOpen: boolean
  appointmentOpen: boolean
  onCloseSettings: () => void
  onCloseAppointment: () => void
}) {
  const t = korean ? ko : en
  const { colors } = useAppTheme().theme
  const [pending, setPending] = useState(false)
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
    if (settingsOpen || appointmentOpen) setError(undefined)
    else setToast(undefined)
  }, [settingsOpen, appointmentOpen])
  const unavailable = pending || device.commandPending || device.state !== "ready"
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
  async function save(action: () => Promise<void>) {
    if (!(await act(action))) return
    setToast(t.saved)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(undefined), 2200)
  }
  const machine = device.category === "machine"
  const operationActive = device.operation != null && device.operation !== "idle"
  const timerActive =
    !machine &&
    (device.timerRunning === true || device.timerPaused === true || (device.timerSeconds ?? 0) > 0)
  const weightText = device.weightGrams != null ? `${device.weightGrams.toFixed(1)} g` : "—"
  const timerLabel = device.timerSource === "app" ? t.appTimer : t.timer
  const timerText = `${(device.timerSeconds ?? 0).toFixed(1)} s`
  const latest = useRef(device)
  latest.current = device
  useEffect(() => {
    if (!machine || device.state !== "ready") return
    const timer = setInterval(() => {
      const current = latest.current
      if (!shouldRefreshMachine(current, performance.now())) return
      void session.refreshMachine(current.id).catch(() => {})
    }, 3000)
    return () => clearInterval(timer)
  }, [machine, device.id, device.state, session])
  const formProps = { device, session, t, pending, unavailable, locked, act, save }
  return (
    <View style={styles.column}>
      {error && <Text text={error} accessibilityRole="alert" style={{ color: colors.error }} />}
      {device.operation === "checkDevice" && (
        <Text text={t.check} accessibilityRole="alert" style={{ color: colors.error }} />
      )}
      {machine && device.state === "ready" && (
        <>
          <View style={styles.row}>
            {(
              [
                ["hotExtraction", t.start],
                ["hotWater", t.water],
                ["onlyExtraction", t.extract],
              ] as [PcmMode, string][]
            ).map(([mode, label]) => (
              <Button
                key={mode}
                text={label}
                disabled={unavailable || operationActive || locked}
                onPress={() => {
                  void act(() => session.startOperation(device.id, mode))
                }}
              />
            ))}
          </View>
          <Button
            text={t.stop}
            disabled={unavailable}
            onPress={() => {
              void act(() => session.stopOperation(device.id))
            }}
          />
          {settingsOpen && (
            <Sheet
              title={t.machineSettings}
              closeLabel={t.close}
              onClose={onCloseSettings}
              error={error}
              toast={toast}
            >
              <TemperatureSettings {...formProps} />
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
              text={t.tare}
              disabled={unavailable}
              onPress={() => {
                void act(() => session.scaleAction(device.id, "tare"))
              }}
            />
          </View>
          {device.timerMode === true && (
            <View style={scaleStyles.readingRow}>
              <View
                accessible
                accessibilityLabel={`${timerLabel} ${timerText}`}
                style={scaleStyles.reading}
              >
                <MaterialCommunityIcons name="timer-outline" size={22} color={colors.textDim} />
                <Text text={timerText} preset="heading" style={scaleStyles.readingValue} />
              </View>
              <View style={styles.row}>
                {timerActive ? (
                  <>
                    <Button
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
                    <Button
                      text={t.timerReset}
                      disabled={unavailable}
                      onPress={() => {
                        void act(() => session.scaleAction(device.id, "resetTimer"))
                      }}
                    />
                  </>
                ) : (
                  <Button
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
              disabled={pending}
              ios_backgroundColor={colors.border}
              onValueChange={(enabled) => {
                void act(() => session.setScaleTimerMode(device.id, enabled))
              }}
              thumbColor={colors.background}
              trackColor={{ false: colors.border, true: colors.tint }}
              value={device.timerMode === true}
            />
          </View>
        </>
      )}
    </View>
  )
}

const scaleStyles = StyleSheet.create({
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
  content: { gap: 16, paddingBottom: 24 },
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
    paddingBottom: 32,
    paddingHorizontal: 24,
    paddingTop: 20,
  },
  scrim: { flex: 1, opacity: 0.45 },
  toast: {
    alignItems: "center",
    borderRadius: 12,
    bottom: 40,
    left: 24,
    paddingHorizontal: 16,
    paddingVertical: 12,
    position: "absolute",
    right: 24,
  },
})
