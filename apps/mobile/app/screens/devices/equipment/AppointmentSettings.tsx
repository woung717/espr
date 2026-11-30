import { useEffect, useState } from "react"
import { StyleSheet, Switch, View } from "react-native"
import { PCM_MODES, pcmModeFromIndex, type Appointment } from "@espr/happygo-ble"

import { Button } from "@/components/Button"
import { ControlChoices, controlStyles } from "@/components/FormControls"
import { Text } from "@/components/Text"
import { TIME_WHEEL_HEIGHT } from "@/components/WheelPicker"
import { useAppTheme } from "@/theme/context"

import type { ControlProps } from "./ControlParts"
import { TimeWheel } from "./TimeWheel"

const HOUR_MAX = 23
const MINUTE_MAX = 59

function clamp(value: number, max: number) {
  return Math.min(max, Math.max(0, Math.trunc(value)))
}

function padded(value: number) {
  return String(value).padStart(2, "0")
}

export function AppointmentSettings({
  device,
  session,
  t,
  unavailable,
  locked,
  save,
}: ControlProps) {
  const { colors } = useAppTheme().theme
  const [appointment, setAppointment] = useState<Appointment | null>(null)
  const [hour, setHour] = useState(0)
  const [minute, setMinute] = useState(0)
  useEffect(() => {
    if (device.appointment) {
      setAppointment({ ...device.appointment })
      setHour(clamp(device.appointment.hour, HOUR_MAX))
      setMinute(clamp(device.appointment.minute, MINUTE_MAX))
    }
  }, [device.appointment])
  const disabled = !!unavailable || locked
  const fieldsDisabled = disabled || !appointment?.enabled
  // Match the machine card action colors so each mode is recognizable at a glance.
  const modeTones = [
    { color: colors.tint, background: colors.tintInactive },
    { color: colors.heat, background: colors.heatBackground },
    { color: colors.success, background: colors.successBackground },
  ]
  return (
    <View style={controlStyles.column}>
      {!appointment && <Text text={t.appointmentUnavailable} />}
      {appointment && (
        <>
          <View
            style={[
              timeStyles.enabledRow,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <Text text={t.enableAppointment} preset="bold" style={timeStyles.enabledLabel} />
            <Switch
              accessibilityLabel={t.enableAppointment}
              disabled={disabled}
              value={appointment.enabled}
              onValueChange={(enabled) => setAppointment({ ...appointment, enabled })}
              thumbColor={colors.machineText}
              trackColor={{ false: colors.border, true: colors.success }}
              ios_backgroundColor={colors.border}
            />
          </View>
          <View style={[controlStyles.column, fieldsDisabled && timeStyles.inactive]}>
            <ControlChoices
              fill
              label={t.extractionMode}
              values={t.modes}
              selected={PCM_MODES[appointment.mode]}
              disabled={fieldsDisabled}
              tones={modeTones}
              onSelect={(mode) => setAppointment({ ...appointment, mode: pcmModeFromIndex(mode) })}
            />
            <View style={controlStyles.column}>
              <Text text={t.scheduledTime} preset="bold" />
              <View style={timeStyles.timeRow}>
                <View style={timeStyles.timeColumn}>
                  <TimeWheel
                    label={t.hour}
                    value={hour}
                    max={HOUR_MAX}
                    disabled={fieldsDisabled}
                    onChange={setHour}
                    testID="appointment-hour"
                  />
                  <Text
                    text={t.hour}
                    preset="bold"
                    size="xs"
                    style={[timeStyles.timeLabel, { color: colors.textDim }]}
                  />
                </View>
                <View style={timeStyles.colonSlot}>
                  <Text text=":" preset="bold" size="xl" />
                </View>
                <View style={timeStyles.timeColumn}>
                  <TimeWheel
                    label={t.minute}
                    value={minute}
                    max={MINUTE_MAX}
                    disabled={fieldsDisabled}
                    onChange={setMinute}
                    testID="appointment-minute"
                  />
                  <Text
                    text={t.minute}
                    preset="bold"
                    size="xs"
                    style={[timeStyles.timeLabel, { color: colors.textDim }]}
                  />
                </View>
              </View>
            </View>
            {appointment.enabled &&
              hour === new Date().getHours() &&
              minute === new Date().getMinutes() && <Text text={t.sameTime} />}
            <ControlChoices
              fill
              label={t.notificationMode}
              values={[t.silent, t.alarm]}
              selected={appointment.tip === "alarm" ? 1 : 0}
              disabled={fieldsDisabled}
              onSelect={(alarm) =>
                setAppointment({ ...appointment, tip: alarm ? "alarm" : "silent" })
              }
            />
            {appointment.tip === "alarm" && (
              <ControlChoices
                fill
                label={t.alarmSound}
                values={t.sounds}
                selected={appointment.beepIndex}
                disabled={fieldsDisabled}
                onSelect={(beepIndex) => setAppointment({ ...appointment, beepIndex })}
              />
            )}
          </View>
          <Button
            preset="filled"
            text={t.saveAppointment}
            disabled={disabled}
            onPress={() => {
              void save(
                () =>
                  session.setAppointment(device.id, {
                    ...appointment,
                    hour,
                    minute,
                  }),
                `${t.appointment}: ${padded(hour)}:${padded(minute)} · ${t.modes[PCM_MODES[appointment.mode]]} · ${appointment.enabled ? t.enabled : t.disabled} · ${appointment.tip === "silent" ? t.silent : `${t.alarm} (${t.sounds[appointment.beepIndex]})`}`,
              )
            }}
          />
        </>
      )}
    </View>
  )
}

const timeStyles = StyleSheet.create({
  colonSlot: {
    height: TIME_WHEEL_HEIGHT,
    justifyContent: "center",
    width: 24,
  },
  enabledLabel: { flex: 1 },
  enabledRow: {
    alignItems: "center",
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
    minHeight: 64,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  inactive: { opacity: 0.45 },
  timeColumn: { alignItems: "center", flex: 1, gap: 6 },
  timeLabel: { textTransform: "uppercase" },
  timeRow: { alignItems: "flex-start", flexDirection: "row", gap: 8 },
})
