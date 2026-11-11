import { useEffect, useState } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import type { Appointment, PcmMode, RangeValue, WorkParameters } from "@espr/happygo-ble"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { TextField } from "@/components/TextField"
import { sessionErrorCode } from "@/services/devices/SessionFailure"
import { useAppTheme } from "@/theme/context"

import type { DeviceRecord, DeviceSession } from "../../modules/device-session/types"

const en = {
  settings: "Machine settings",
  start: "Start heated extraction",
  water: "Start hot water",
  extract: "Start extraction",
  stop: "Stop machine",
  check: "Stop is unconfirmed. Check the machine directly, reconnect, and confirm its state.",
  refresh: "Read machine state",
  temperature: "Target temperature",
  setTemperature: "Set temperature",
  unit: "Temperature unit",
  presetName: "Preset name",
  savePreset: "Save preset",
  removePreset: "Delete preset",
  apply: "Apply",
  pressure: "Extraction pressure",
  pressureLevels: ["Low", "Medium", "High"],
  soaking: "Soaking time",
  standstill: "Standstill time",
  extraction: "Extraction time",
  saveParameters: "Save extraction settings",
  appointment: "Time preset",
  mode: "Mode",
  modes: ["Heated extraction", "Hot water", "Extraction"],
  hour: "Hour",
  minute: "Minute",
  silent: "Silent mode",
  alarm: "Alarm mode",
  enabled: "Enabled",
  disabled: "Disabled",
  sounds: ["Ding dong", "Di di", "Bu gu", "Bi bi"],
  saveAppointment: "Save time preset",
  sync: "Synchronize clock",
  synced: "Clock synchronized",
  remove: "Unregister",
  confirmRemove: "Confirm unregister",
  cancel: "Cancel",
  sensor: "Measurement sensor",
  sensors: ["Total", "Lower", "Upper"],
  tare: "Tare",
  timerStart: "Start scale timer",
  timerPause: "Pause scale timer",
  timerReset: "Reset scale timer",
  waiting: "Select a sensor to display weight",
  timer: "Scale timer",
  appTimer: "App timer",
  error: "Operation failed. Check the connection and settings.",
  invalid: "Enter a valid value within the displayed range.",
  sameTime: "This time is the current minute. The device schedules it for tomorrow.",
}
const ko: typeof en = {
  settings: "머신 설정",
  start: "가열 추출 시작",
  water: "온수 시작",
  extract: "추출 시작",
  stop: "머신 정지",
  check: "정지가 확인되지 않았습니다. 기기를 직접 확인하고 다시 연결하여 상태를 확인하세요.",
  refresh: "머신 상태 읽기",
  temperature: "목표 온도",
  setTemperature: "온도 설정",
  unit: "온도 단위",
  presetName: "프리셋 이름",
  savePreset: "프리셋 저장",
  removePreset: "프리셋 삭제",
  apply: "적용",
  pressure: "추출 압력",
  pressureLevels: ["낮음", "중간", "높음"],
  soaking: "침수 시간",
  standstill: "대기 시간",
  extraction: "추출 시간",
  saveParameters: "추출 설정 저장",
  appointment: "예약",
  mode: "작동 모드",
  modes: ["가열 추출", "온수", "추출"],
  hour: "시",
  minute: "분",
  silent: "무음 모드",
  alarm: "알람 모드",
  enabled: "사용",
  disabled: "사용 안 함",
  sounds: ["딩동", "디디", "뻐꾸기", "비비"],
  saveAppointment: "예약 저장",
  sync: "시각 동기화",
  synced: "시각 동기화 완료",
  remove: "등록 해제",
  confirmRemove: "등록 해제 확인",
  cancel: "취소",
  sensor: "측정 센서",
  sensors: ["전체", "하단", "상단"],
  tare: "영점",
  timerStart: "저울 타이머 시작",
  timerPause: "저울 타이머 일시정지",
  timerReset: "저울 타이머 초기화",
  waiting: "센서를 선택하면 무게가 표시됩니다",
  timer: "저울 타이머",
  appTimer: "앱 타이머",
  error: "작업에 실패했습니다. 연결과 설정을 확인하세요.",
  invalid: "표시된 범위 안의 올바른 값을 입력하세요.",
  sameTime: "현재 시각과 같은 분입니다. 기기에서 내일로 예약됩니다.",
}
function numeric(value: string) {
  if (!value.trim() || !Number.isFinite(Number(value))) throw new RangeError("Invalid number")
  return Number(value)
}
function temperature(wire: number, fahrenheit: boolean) {
  return fahrenheit ? wire : (wire - 32) / 1.8
}

function Field({
  label,
  value,
  onChange,
  disabled = false,
  numericInput = true,
}: {
  label: string
  value: string
  onChange: (text: string) => void
  disabled?: boolean
  numericInput?: boolean
}) {
  const { colors } = useAppTheme().theme
  return (
    <View style={styles.column}>
      <Text text={label} />
      <TextField
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        editable={!disabled}
        keyboardType={numericInput ? "decimal-pad" : "default"}
        style={[styles.input, { color: colors.text, borderColor: colors.border }]}
      />
    </View>
  )
}
function Choices({
  label,
  values,
  selected,
  onSelect,
  disabled,
}: {
  label: string
  values: string[]
  selected: number
  onSelect: (index: number) => void
  disabled?: boolean
}) {
  const { colors } = useAppTheme().theme
  return (
    <View style={styles.column}>
      <Text text={label} />
      <View style={styles.row}>
        {values.map((value, index) => (
          <Pressable
            key={value}
            accessibilityRole="radio"
            accessibilityLabel={value}
            accessibilityState={{ checked: selected === index, disabled }}
            disabled={disabled}
            onPress={() => onSelect(index)}
            style={[
              styles.choice,
              { borderColor: selected === index ? colors.tint : colors.border },
            ]}
          >
            <Text text={value} />
          </Pressable>
        ))}
      </View>
    </View>
  )
}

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
  const [target, setTarget] = useState("")
  const [name, setName] = useState("")
  const [parameters, setParameters] = useState<Record<keyof WorkParameters, string>>({
    pressure: "",
    soaking: "",
    standstill: "",
    extraction: "",
  })
  const [appointment, setAppointment] = useState<Appointment | null>(null)
  const [hour, setHour] = useState("")
  const [minute, setMinute] = useState("")
  const fahrenheit = device.temperatureUnit === "fahrenheit"
  const bounds = device.temperatureSettings
  const work = device.workParameters
  const unavailable = pending || device.commandPending || device.state !== "ready"
  useEffect(() => {
    if (bounds) setTarget(String(Number(temperature(bounds.presetWire, fahrenheit).toFixed(1))))
  }, [bounds, fahrenheit])
  useEffect(() => {
    if (work)
      setParameters({
        pressure: String(work.pressure.value),
        soaking: String(work.soaking.value),
        standstill: String(work.standstill.value),
        extraction: String(work.extraction?.value ?? ""),
      })
  }, [work])
  useEffect(() => {
    if (device.appointment) {
      setAppointment({ ...device.appointment })
      setHour(String(device.appointment.hour))
      setMinute(String(device.appointment.minute))
    }
  }, [device.appointment])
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
  const numberField = (key: keyof WorkParameters, label: string, range: RangeValue, step = 1) => (
    <Field
      key={key}
      label={`${label} (${range.min}–${range.max}${step > 1 ? `, +${step}` : ""})`}
      value={parameters[key]}
      disabled={unavailable || locked}
      onChange={(value) => setParameters((current) => ({ ...current, [key]: value }))}
    />
  )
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
              <Choices
                label={t.unit}
                values={["°C", "°F"]}
                selected={fahrenheit ? 1 : 0}
                disabled={pending}
                onSelect={(index) => {
                  void act(() =>
                    session.setTemperatureUnit(device.id, index ? "fahrenheit" : "celsius"),
                  )
                }}
              />
              {bounds && (
                <>
                  <Text
                    text={`${temperature(bounds.minWire, fahrenheit).toFixed(1)}–${temperature(bounds.maxWire, fahrenheit).toFixed(1)} °${fahrenheit ? "F" : "C"}`}
                  />
                  <Field
                    label={t.temperature}
                    value={target}
                    onChange={setTarget}
                    disabled={unavailable}
                  />
                  <Button
                    text={t.setTemperature}
                    disabled={unavailable || locked}
                    onPress={() => {
                      void act(() =>
                        session.setTemperature(
                          device.id,
                          numeric(target),
                          fahrenheit ? "fahrenheit" : "celsius",
                        ),
                      )
                    }}
                  />
                  <Field
                    label={t.presetName}
                    value={name}
                    onChange={setName}
                    numericInput={false}
                    disabled={pending}
                  />
                  <Button
                    text={t.savePreset}
                    disabled={pending}
                    onPress={() => {
                      void act(() =>
                        session.savePreset(
                          device.id,
                          name,
                          numeric(target),
                          fahrenheit ? "fahrenheit" : "celsius",
                        ),
                      )
                    }}
                  />
                  {(device.presets ?? []).map((preset) => (
                    <View key={preset.name} style={styles.column}>
                      <Text
                        text={`${preset.name} · ${temperature(preset.wire, fahrenheit).toFixed(1)} °${fahrenheit ? "F" : "C"}`}
                      />
                      <View style={styles.row}>
                        <Button
                          text={t.apply}
                          disabled={unavailable || locked}
                          onPress={() => {
                            void act(() =>
                              session.setTemperature(device.id, preset.wire, "fahrenheit"),
                            )
                          }}
                        />
                        <Button
                          text={t.removePreset}
                          disabled={pending}
                          onPress={() => {
                            void act(() => session.removePreset(device.id, preset.name))
                          }}
                        />
                      </View>
                    </View>
                  ))}
                </>
              )}
              {work && (
                <>
                  <Text text={t.pressure} />
                  {work.pressure.min === 0 && work.pressure.max === 2 ? (
                    <Choices
                      label={t.pressure}
                      values={t.pressureLevels}
                      selected={Number(parameters.pressure)}
                      disabled={unavailable || locked}
                      onSelect={(index) =>
                        setParameters((current) => ({ ...current, pressure: String(index) }))
                      }
                    />
                  ) : (
                    <View style={styles.row}>
                      <Button
                        text="−"
                        accessibilityLabel={`${t.pressure} −`}
                        disabled={
                          unavailable || locked || Number(parameters.pressure) <= work.pressure.min
                        }
                        onPress={() =>
                          setParameters((current) => ({
                            ...current,
                            pressure: String(
                              Math.max(work.pressure.min, Number(current.pressure) - 1),
                            ),
                          }))
                        }
                      />
                      <Text
                        text={
                          t.pressureLevels[
                            Number(parameters.pressure) <=
                            work.pressure.min + (work.pressure.max - work.pressure.min) / 3
                              ? 0
                              : Number(parameters.pressure) <=
                                  work.pressure.min +
                                    (2 * (work.pressure.max - work.pressure.min)) / 3
                                ? 1
                                : 2
                          ]
                        }
                      />
                      <Button
                        text="+"
                        accessibilityLabel={`${t.pressure} +`}
                        disabled={
                          unavailable || locked || Number(parameters.pressure) >= work.pressure.max
                        }
                        onPress={() =>
                          setParameters((current) => ({
                            ...current,
                            pressure: String(
                              Math.min(work.pressure.max, Number(current.pressure) + 1),
                            ),
                          }))
                        }
                      />
                    </View>
                  )}
                  {numberField("soaking", t.soaking, work.soaking)}
                  {numberField("standstill", t.standstill, work.standstill)}
                  {work.extraction && numberField("extraction", t.extraction, work.extraction, 10)}
                  <Button
                    text={t.saveParameters}
                    disabled={unavailable || locked}
                    onPress={() => {
                      void act(() =>
                        session.setWorkParameters(device.id, {
                          pressure: numeric(parameters.pressure),
                          soaking: numeric(parameters.soaking),
                          standstill: numeric(parameters.standstill),
                          ...(work.extraction
                            ? { extraction: numeric(parameters.extraction) }
                            : {}),
                        }),
                      )
                    }}
                  />
                </>
              )}
              {appointment && (
                <>
                  <Text text={t.appointment} preset="subheading" />
                  <Choices
                    label={t.mode}
                    values={t.modes}
                    selected={appointment.mode}
                    disabled={unavailable || locked}
                    onSelect={(mode) => setAppointment({ ...appointment, mode })}
                  />
                  <Field
                    label={t.hour}
                    value={hour}
                    onChange={setHour}
                    disabled={unavailable || locked}
                  />
                  <Field
                    label={t.minute}
                    value={minute}
                    onChange={setMinute}
                    disabled={unavailable || locked}
                  />
                  {Number(hour) === new Date().getHours() &&
                    Number(minute) === new Date().getMinutes() && <Text text={t.sameTime} />}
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
                      void act(() =>
                        session.setAppointment(device.id, {
                          ...appointment,
                          hour: numeric(hour),
                          minute: numeric(minute),
                        }),
                      )
                    }}
                  />
                </>
              )}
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
const styles = StyleSheet.create({
  choice: { borderRadius: 8, borderWidth: 2, padding: 12 },
  column: { gap: 12 },
  input: { borderRadius: 8, borderWidth: 1, minHeight: 48, padding: 12 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
})
