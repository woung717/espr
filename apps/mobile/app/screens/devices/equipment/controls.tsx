import { Pressable, StyleSheet, View } from "react-native"

import { Text } from "@/components/Text"
import { TextField } from "@/components/TextField"
import enTranslations from "@/i18n/en"
import koTranslations from "@/i18n/ko"
import { useAppTheme } from "@/theme/context"

import type { DeviceRecord, DeviceSession } from "../../../../modules/device-session/types"

export const en = enTranslations.equipment
export const ko = koTranslations.equipment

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
