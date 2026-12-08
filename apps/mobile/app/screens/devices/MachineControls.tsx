import { useCallback, useEffect, useRef, useState } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import { modeForStateCode, temperatureFromWire, temperatureToWire } from "@espr/happygo-ble"
import { MaterialCommunityIcons } from "@expo/vector-icons"

import { AppSheet } from "@/components/AppSheet"
import { MachinePresetList } from "@/components/equipment/MachinePresetList"
import { controlStyles } from "@/components/FormControls"
import { Text } from "@/components/Text"
import { translationsFor } from "@/i18n"
import { useAppTheme } from "@/theme/context"

import { AppointmentSettings } from "./equipment/AppointmentSettings"
import { shouldRefreshMachine } from "./equipment/ControlParts"
import { ExtractionSettings } from "./equipment/ExtractionSettings"
import { PreheatSettings } from "./equipment/PreheatSettings"
import { PresetNameDialog } from "./equipment/PresetNameDialog"
import { TemperatureSettings } from "./equipment/TemperatureSettings"
import { useSettingsAutoSave } from "./equipment/useSettingsAutoSave"
import type { EquipmentControlsProps } from "./equipmentControlsTypes"
import { useEquipmentActions } from "./useEquipmentActions"

export function MachineControls({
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
}: EquipmentControlsProps) {
  const t = translationsFor(korean ? "ko" : "en").equipment
  const { colors } = useAppTheme().theme
  const { pending, error, setError, toast, notify, act, save } = useEquipmentActions(t)
  const [preheatOpen, setPreheatOpen] = useState(false)
  const [presetDraft, setPresetDraft] = useState<{
    value: number
    unit: "celsius" | "fahrenheit"
  }>()
  const [presetName, setPresetName] = useState("")
  const [notice, setNotice] = useState<string>()
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current)
    },
    [],
  )
  useEffect(() => {
    if (!settingsOpen) setPresetDraft(undefined)
    if (settingsOpen || appointmentOpen || presetsOpen || preheatOpen) setError(undefined)
  }, [settingsOpen, appointmentOpen, presetsOpen, preheatOpen, setError])
  useEffect(() => {
    if (device.state !== "ready") setPreheatOpen(false)
  }, [device.state])
  const unavailable =
    pending || device.initializing || device.commandPending || device.state !== "ready"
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
  const { autoSave, isSaving } = useSettingsAutoSave(save)
  const operationActive = device.operation != null && device.operation !== "idle"
  const runningMode = modeForStateCode(device.machineState)
  const machineRunning = runningMode != null
  const preheatWire = device.preheatTemperature
    ? device.preheatTemperature.unit === "fahrenheit"
      ? device.preheatTemperature.value
      : temperatureToWire(device.preheatTemperature.value, "celsius")
    : device.temperatureSettings?.presetWire
  const preheatValue =
    preheatWire == null
      ? null
      : device.temperatureUnit === "fahrenheit"
        ? preheatWire
        : temperatureFromWire(preheatWire, "celsius")
  const temperatureSymbol = device.temperatureUnit === "fahrenheit" ? "F" : "C"
  const preheatRunning =
    device.preheating === true && (runningMode === "hotExtraction" || runningMode === "hotWater")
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
  const latest = useRef(device)
  latest.current = device
  useEffect(() => {
    if (device.state !== "ready" || (settingsOnly && !settingsOpen)) return
    const timer = setInterval(() => {
      const current = latest.current
      if (shouldRefreshMachine(current, performance.now()))
        void session.refreshMachine(current.id).catch(() => {})
    }, 3000)
    return () => clearInterval(timer)
  }, [device.id, device.state, session, settingsOnly, settingsOpen])
  const formProps = {
    device,
    session,
    t,
    pending,
    unavailable: isSaving ? device.state !== "ready" : unavailable,
    locked,
    save,
    autoSave,
    autoSaving: isSaving,
  }
  if (device.state !== "ready") return null
  return (
    <View style={controlStyles.column}>
      {!settingsOnly && error && (
        <Text text={error} accessibilityRole="alert" style={{ color: colors.error }} />
      )}
      {!settingsOnly && device.operation === "checkDevice" && (
        <Text text={t.check} accessibilityRole="alert" style={{ color: colors.error }} />
      )}
      {!settingsOnly && (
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
              runningMode === mode &&
              !(preheatRunning && (mode === "hotExtraction" || mode === "hotWater"))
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
            onStart={(value, unit, includeExtraction) => {
              void act(() => session.startPreheat(device.id, value, unit, includeExtraction)).then(
                (started) => {
                  if (!started) return
                  setNotice(undefined)
                  setPreheatOpen(false)
                },
              )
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
