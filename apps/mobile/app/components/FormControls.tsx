import { Pressable, StyleSheet, View } from "react-native"

import { Text } from "@/components/Text"
import { TextField } from "@/components/TextField"
import { useAppTheme } from "@/theme/context"

export function ControlField({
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
      containerStyle={controlStyles.field}
      label={label}
      accessibilityLabel={label}
      autoFocus={autoFocus}
      value={value}
      onChangeText={onChange}
      editable={!disabled}
      keyboardType={numericInput ? "decimal-pad" : "default"}
      style={numericInput ? controlStyles.numericInput : undefined}
      LabelTextProps={{ preset: "bold" }}
    />
  )
}

export interface ChoiceTone {
  color: string
  background: string
}

export function ControlChoices({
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
    <View style={controlStyles.column}>
      <Text text={label} preset="bold" />
      <View style={[controlStyles.row, fill && controlStyles.fillRow]}>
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
                controlStyles.choice,
                fill && controlStyles.fillChoice,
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
                  fill && controlStyles.fillChoiceText,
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

export const controlStyles = StyleSheet.create({
  choice: { borderRadius: 12, borderWidth: 1, padding: 12 },
  column: { gap: 12 },
  field: { minWidth: 100, width: "100%" },
  fillChoice: { alignItems: "center", flex: 1, justifyContent: "center", minWidth: 0 },
  fillChoiceText: { textAlign: "center" },
  fillRow: { flexWrap: "nowrap" },
  numericInput: { fontSize: 20, textAlign: "center" },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
})
