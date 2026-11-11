import { useState } from "react"
import { View } from "react-native"
import type { PcmMode } from "@espr/happygo-ble"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { sessionErrorCode } from "@/services/devices/SessionFailure"
import { useAppTheme } from "@/theme/context"

import { AppointmentSettings } from "./equipment/AppointmentSettings"
import { en, ko, Choices, styles } from "./equipment/controls"
import { ExtractionSettings } from "./equipment/ExtractionSettings"
import { TemperatureSettings } from "./equipment/TemperatureSettings"
import type { DeviceRecord, DeviceSession } from "../../modules/device-session/types"

export function EquipmentControls({
  device,
  session,
  korean,
  locked,
}: {
  device: DeviceRecord
  session: DeviceSession
  korean: boolean
  locked: boolean
}) {
  const t = korean ? ko : en
  const { colors } = useAppTheme().theme
  const [open, setOpen] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const unavailable = pending || device.commandPending || device.state !== "ready"
  async function act(action: () => Promise<void>) {
    setError(undefined)
    setPending(true)
    try {
      await action()
    } catch (reason) {
      const code = sessionErrorCode(reason)
      setError(
        code === "invalidSetting" ? t.invalid : code === "stopUnconfirmed" ? t.check : t.error,
      )
    } finally {
      setPending(false)
    }
  }
  const machine = device.category === "machine"
  const operationActive = device.operation != null && device.operation !== "idle"
  const formProps = { device, session, t, pending, unavailable, locked, act }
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
          <Button
            text={t.refresh}
            disabled={unavailable}
            onPress={() => {
              void act(() => session.refreshMachine(device.id))
            }}
          />
          <Button text={t.settings} onPress={() => setOpen(!open)} />
          {open && (
            <View style={styles.column}>
              <TemperatureSettings {...formProps} />
              <ExtractionSettings {...formProps} />
              <AppointmentSettings {...formProps} />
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
            </View>
          )}
        </>
      )}
      {!machine && device.model === "OLD_DOUBLE" && device.state === "ready" && (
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
          <View style={styles.row}>
            {(
              [
                ["tare", t.tare],
                ["startTimer", t.timerStart],
                ["pauseTimer", t.timerPause],
                ["resetTimer", t.timerReset],
              ] as const
            ).map(([action, label]) => (
              <Button
                key={action}
                text={label}
                disabled={unavailable}
                onPress={() => {
                  void act(() => session.scaleAction(device.id, action))
                }}
              />
            ))}
          </View>
        </>
      )}
      {!machine && device.timerSeconds != null && (
        <Text
          text={`${device.timerSource === "app" ? t.appTimer : t.timer} · ${device.timerSeconds.toFixed(1)} s`}
        />
      )}
      {removing ? (
        <View style={styles.row}>
          <Button
            text={t.confirmRemove}
            disabled={pending || locked}
            onPress={() => {
              void act(() => session.unregister(device.id))
            }}
          />
          <Button text={t.cancel} onPress={() => setRemoving(false)} />
        </View>
      ) : (
        <Button text={t.remove} disabled={pending || locked} onPress={() => setRemoving(true)} />
      )}
    </View>
  )
}
