import { Pressable, StyleSheet, View } from "react-native"

import { Text } from "@/components/Text"
import { TextField } from "@/components/TextField"
import { useAppTheme } from "@/theme/context"

import type { DeviceRecord, DeviceSession } from "../../../../modules/device-session/types"

export const en = {
  start: "Start heated extraction",
  actionLabels: { hotExtraction: "Heat+brew", hotWater: "Heat", onlyExtraction: "Brew" },
  water: "Start hot water",
  extract: "Start extraction",
  stop: "Stop machine",
  check: "Stop is unconfirmed. Check the machine directly, reconnect, and confirm its state.",
  machineSettings: "Extraction settings",
  temperature: "Target temperature",
  preheat: "Preheat",
  preheatTemperature: "Preheat temperature",
  preheatHint: "Heats and extracts at the preheat temperature, then restores the current target.",
  startPreheat: "Start preheat",
  stopPreheat: "Stop preheat",
  preheatRestoring: "Restoring",
  preheatDone: "Restored",
  preheatFailed: "Failed",
  preheating: "Preheating",
  setTemperature: "Set temperature",
  decrease: "Decrease",
  increase: "Increase",
  unit: "Temperature unit",
  loadPreset: "Load preset",
  noPresets: "No saved presets",
  presetHint: "Saved on this phone. Tap a preset to apply its settings to the machine.",
  cancel: "Cancel",
  confirmSave: "Save",
  presetName: "Preset name",
  savePreset: "Save preset",
  removePreset: "Delete preset",
  apply: "Apply",
  pressure: "Extraction pressure",
  pressureLevels: ["Low", "Medium", "High"],
  soaking: "Pre-infusion time",
  standstill: "Pre-infusion wait time",
  extraction: "Extraction time",
  saveParameters: "Save extraction settings",
  appointment: "Extraction schedule",
  enableAppointment: "Enable schedule",
  appointmentUnavailable: "No extraction schedule has been read from the machine yet.",
  extractionMode: "Extraction mode",
  scheduledTime: "Scheduled time",
  notificationMode: "Notification mode",
  alarmSound: "Alarm sound",
  modes: ["Heated extraction", "Hot water", "Extraction"],
  hour: "Hour",
  minute: "Minute",
  silent: "Silent",
  alarm: "Alarm",
  enabled: "Enabled",
  disabled: "Disabled",
  sounds: ["Ding dong", "Di di", "Bu gu", "Bi bi"],
  saveAppointment: "Save extraction schedule",
  sync: "Synchronize clock",
  synced: "Clock synchronized",
  sensor: "Measurement sensor",
  sensors: ["Total", "Lower", "Upper"],
  tare: "Tare",
  setDose: "Set as dose",
  doseSet: "Dose set",
  timerMode: "Timer mode",
  timerModeHint: "Starts when weight rises from 0 g.",
  timerStart: "Start",
  timerStop: "Stop",
  timerResume: "Resume",
  timerResetStop: "Stop and reset timer",
  waiting: "Select a sensor to display weight",
  timer: "Scale timer",
  appTimer: "App timer",
  weight: "Weight",
  error: "Operation failed. Check the connection and settings.",
  invalid: "Enter a valid value within the displayed range.",
  saved: "Settings saved",
  sameTime: "This time is the current minute. The device schedules it for tomorrow.",
}
export const ko: typeof en = {
  start: "가열 추출 시작",
  actionLabels: { hotExtraction: "가열+추출", hotWater: "가열", onlyExtraction: "추출" },
  water: "온수 시작",
  extract: "추출 시작",
  stop: "머신 정지",
  check: "정지가 확인되지 않았습니다. 기기를 직접 확인하고 다시 연결하여 상태를 확인하세요.",
  machineSettings: "추출 설정",
  temperature: "목표 온도",
  preheat: "예열",
  preheatTemperature: "예열 온도",
  preheatHint: "예열 온도로 가열·추출한 뒤 현재 목표 온도로 복원합니다.",
  startPreheat: "예열 시작",
  stopPreheat: "예열 정지",
  preheatRestoring: "복원 중",
  preheatDone: "복원 완료",
  preheatFailed: "복원 실패",
  preheating: "예열 중",
  setTemperature: "온도 설정",
  decrease: "감소",
  increase: "증가",
  unit: "온도 단위",
  loadPreset: "프리셋 불러오기",
  noPresets: "저장된 프리셋이 없습니다",
  presetHint: "이 휴대폰에 저장된 프리셋입니다. 선택하면 머신에 설정을 적용합니다.",
  cancel: "취소",
  confirmSave: "저장",
  presetName: "프리셋 이름",
  savePreset: "프리셋 저장",
  removePreset: "프리셋 삭제",
  apply: "적용",
  pressure: "추출 압력",
  pressureLevels: ["낮음", "중간", "높음"],
  soaking: "프리인퓨전 시간",
  standstill: "프리인퓨전 대기 시간",
  extraction: "추출 시간",
  saveParameters: "추출 설정 저장",
  appointment: "추출 예약",
  enableAppointment: "예약 사용",
  appointmentUnavailable: "기기에서 추출 예약 정보를 아직 읽지 못했습니다.",
  extractionMode: "추출 모드",
  scheduledTime: "예약 시각",
  notificationMode: "알림 방식",
  alarmSound: "알람 소리",
  modes: ["가열 추출", "온수", "추출"],
  hour: "시",
  minute: "분",
  silent: "무음",
  alarm: "알람",
  enabled: "사용",
  disabled: "사용 안 함",
  sounds: ["딩동", "디디", "뻐꾸기", "비비"],
  saveAppointment: "추출 예약 저장",
  sync: "시각 동기화",
  synced: "시각 동기화 완료",
  sensor: "측정 센서",
  sensors: ["전체", "하단", "상단"],
  tare: "영점",
  setDose: "도징량으로 설정",
  doseSet: "도징량 설정",
  timerMode: "타이머 모드",
  timerModeHint: "0 g에서 무게가 올라가면 자동으로 시작합니다.",
  timerStart: "시작",
  timerStop: "정지",
  timerResume: "재개",
  timerResetStop: "타이머 정지 및 초기화",
  waiting: "센서를 선택하면 무게가 표시됩니다",
  timer: "저울 타이머",
  appTimer: "앱 타이머",
  weight: "무게",
  error: "작업에 실패했습니다. 연결과 설정을 확인하세요.",
  invalid: "표시된 범위 안의 올바른 값을 입력하세요.",
  saved: "설정이 저장되었습니다",
  sameTime: "현재 시각과 같은 분입니다. 기기에서 내일로 예약됩니다.",
}
export function numeric(value: string) {
  if (!value.trim() || !Number.isFinite(Number(value))) throw new RangeError("Invalid number")
  return Number(value)
}
export function temperature(wire: number, fahrenheit: boolean) {
  return fahrenheit ? wire : (wire - 32) / 1.8
}

export function Field({
  label,
  value,
  onChange,
  disabled = false,
  numericInput = true,
  autoFocus = false,
}: {
  label: string
  value: string
  onChange: (text: string) => void
  disabled?: boolean
  numericInput?: boolean
  autoFocus?: boolean
}) {
  return (
    <TextField
      containerStyle={styles.field}
      label={label}
      accessibilityLabel={label}
      autoFocus={autoFocus}
      value={value}
      onChangeText={onChange}
      editable={!disabled}
      keyboardType={numericInput ? "decimal-pad" : "default"}
      style={numericInput ? styles.numericInput : undefined}
      LabelTextProps={{ preset: "bold" }}
    />
  )
}

export interface ChoiceTone {
  color: string
  background: string
}

export function Choices({
  label,
  values,
  selected,
  onSelect,
  disabled,
  fill = false,
  tones,
  emphasizeSelectedText = false,
}: {
  label: string
  values: string[]
  selected: number
  onSelect: (index: number) => void
  disabled?: boolean
  fill?: boolean
  /** Optional per-option accent matching the machine card action buttons. */
  tones?: readonly ChoiceTone[]
  /** Accent and bold the selected label, used by the temperature unit choice. */
  emphasizeSelectedText?: boolean
}) {
  const { colors } = useAppTheme().theme
  return (
    <View style={styles.column}>
      <Text text={label} preset="bold" />
      <View style={[styles.row, fill && styles.fillRow]}>
        {values.map((value, index) => {
          const tone = tones?.[index]
          return (
            <Pressable
              key={value}
              accessibilityRole="radio"
              accessibilityLabel={value}
              accessibilityState={{ checked: selected === index, disabled }}
              disabled={disabled}
              onPress={() => onSelect(index)}
              style={[
                styles.choice,
                fill && styles.fillChoice,
                {
                  borderColor: tone
                    ? selected === index
                      ? tone.color
                      : colors.transparent
                    : selected === index
                      ? colors.tint
                      : colors.border,
                  backgroundColor: tone
                    ? tone.background
                    : selected === index
                      ? colors.tintInactive
                      : colors.surface,
                },
              ]}
            >
              <Text
                text={value}
                preset={emphasizeSelectedText && selected === index ? "bold" : "default"}
                style={[
                  fill && styles.fillChoiceText,
                  tone && { color: tone.color },
                  emphasizeSelectedText && selected === index && !tone && { color: colors.tint },
                ]}
              />
            </Pressable>
          )
        })}
      </View>
    </View>
  )
}

export const styles = StyleSheet.create({
  choice: { borderRadius: 12, borderWidth: 1, padding: 12 },
  column: { gap: 12 },
  field: { minWidth: 100, width: "100%" },
  fillChoice: { alignItems: "center", flex: 1, justifyContent: "center", minWidth: 0 },
  fillChoiceText: { textAlign: "center" },
  fillRow: { flexWrap: "nowrap" },
  numericInput: { fontSize: 20, textAlign: "center" },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
})

export interface ControlProps {
  device: DeviceRecord
  session: DeviceSession
  t: typeof en
  error?: string
  pending: boolean
  unavailable: boolean | undefined
  locked: boolean
  act: (action: () => Promise<void>) => Promise<boolean>
  autoSaving: boolean
  autoSave: (action: () => Promise<void>, detail: string) => void
  save: (action: () => Promise<void>, detail?: string) => Promise<boolean>
}

/** Skip polling while a command or operation owns the machine, and while pushed status is fresh. */
export function shouldRefreshMachine(device: DeviceRecord, now: number) {
  if (device.state !== "ready" || device.commandPending) return false
  if (device.operation != null && device.operation !== "idle") return false
  return device.receivedAtMs == null || now - device.receivedAtMs >= 5000
}
