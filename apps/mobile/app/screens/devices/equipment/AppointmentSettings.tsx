import { useEffect, useState } from "react"
import { View } from "react-native"
import type { Appointment } from "@espr/happygo-ble"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"

import { Choices, Field, numeric, styles, type ControlProps } from "./controls"

export function AppointmentSettings({
  device,
  session,
  t,
  unavailable,
  locked,
  save,
}: ControlProps) {
  const [appointment, setAppointment] = useState<Appointment | null>(null)
  const [hour, setHour] = useState("")
  const [minute, setMinute] = useState("")
  useEffect(() => {
    if (device.appointment) {
      setAppointment({ ...device.appointment })
      setHour(String(device.appointment.hour))
      setMinute(String(device.appointment.minute))
    }
  }, [device.appointment])
  return (
    <View style={styles.column}>
      {!appointment && <Text text={t.appointmentUnavailable} />}
      {appointment && (
        <>
          <Choices
            label={t.mode}
            values={t.modes}
            selected={appointment.mode}
            disabled={unavailable || locked}
            onSelect={(mode) => setAppointment({ ...appointment, mode })}
          />
          <Field label={t.hour} value={hour} onChange={setHour} disabled={unavailable || locked} />
          <Field
            label={t.minute}
            value={minute}
            onChange={setMinute}
            disabled={unavailable || locked}
          />
          {Number(hour) === new Date().getHours() && Number(minute) === new Date().getMinutes() && (
            <Text text={t.sameTime} />
          )}
          <Choices
            label={t.appointment}
            values={[t.disabled, t.enabled]}
            selected={appointment.enabled ? 1 : 0}
            disabled={unavailable || locked}
            onSelect={(enabled) => setAppointment({ ...appointment, enabled: !!enabled })}
          />
          <Choices
            label={t.mode}
            values={[t.silent, t.alarm]}
            selected={appointment.tip === "alarm" ? 1 : 0}
            disabled={unavailable || locked}
            onSelect={(alarm) =>
              setAppointment({ ...appointment, tip: alarm ? "alarm" : "silent" })
            }
          />
          {appointment.tip === "alarm" && (
            <Choices
              label={t.alarm}
              values={t.sounds}
              selected={appointment.beepIndex}
              disabled={unavailable || locked}
              onSelect={(beepIndex) => setAppointment({ ...appointment, beepIndex })}
            />
          )}
          <Button
            text={t.saveAppointment}
            disabled={unavailable || locked}
            onPress={() => {
              void save(
                () =>
                  session.setAppointment(device.id, {
                    ...appointment,
                    hour: numeric(hour),
                    minute: numeric(minute),
                  }),
                `${t.appointment}: ${String(Number(hour)).padStart(2, "0")}:${String(Number(minute)).padStart(2, "0")} · ${t.modes[appointment.mode]} · ${appointment.enabled ? t.enabled : t.disabled} · ${appointment.tip === "silent" ? t.silent : `${t.alarm} (${t.sounds[appointment.beepIndex]})`}`,
              )
            }}
          />
        </>
      )}
    </View>
  )
}
