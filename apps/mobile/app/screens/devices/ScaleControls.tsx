import { useState } from "react"
import { Pressable, StyleSheet, Switch, View } from "react-native"
import { MaterialCommunityIcons } from "@expo/vector-icons"

import { Button } from "@/components/Button"
import { ControlChoices, controlStyles } from "@/components/FormControls"
import { Text } from "@/components/Text"
import { translationsFor } from "@/i18n"
import { isWeightDose, setDoseGrams } from "@/services/extraction/dose"
import { useAppTheme } from "@/theme/context"

import type { EquipmentControlsProps } from "./equipmentControlsTypes"
import { useEquipmentActions } from "./useEquipmentActions"

export function ScaleControls({ device, session, korean, onToast }: EquipmentControlsProps) {
  const t = translationsFor(korean ? "ko" : "en").equipment
  const { colors } = useAppTheme().theme
  const { pending, error, act } = useEquipmentActions(t)
  const [resettingTimer, setResettingTimer] = useState(false)
  const unavailable =
    pending || device.initializing || device.commandPending || device.state !== "ready"
  const timerActive =
    !resettingTimer &&
    (device.timerRunning === true || device.timerPaused === true || (device.timerSeconds ?? 0) > 0)
  const timerLabel = device.timerSource === "app" ? t.appTimer : t.timer
  const timerText = `${(resettingTimer ? 0 : (device.timerSeconds ?? 0)).toFixed(1)} s`
  const weightText = device.weightGrams != null ? `${device.weightGrams.toFixed(1)} g` : "—"
  const weightCanSetDose = device.weightGrams != null && isWeightDose(device.weightGrams)
  const setDoseFromWeight = () => {
    const grams = device.weightGrams
    if (grams == null || !isWeightDose(grams)) return
    if (setDoseGrams(grams)) onToast?.(`${t.doseSet} · ${grams.toFixed(1)} g`)
  }
  if (device.state !== "ready") return null
  return (
    <View style={controlStyles.column}>
      {error && <Text text={error} accessibilityRole="alert" style={{ color: colors.error }} />}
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
              onPress={setDoseFromWeight}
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
          <View style={controlStyles.row}>
            {timerActive ? (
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
          <ControlChoices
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
    </View>
  )
}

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
