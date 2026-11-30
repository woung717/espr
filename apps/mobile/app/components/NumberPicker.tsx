import { useMemo } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import { Feather } from "@expo/vector-icons"

import { Text } from "@/components/Text"
import { useAppTheme } from "@/theme/context"

import { WheelPicker } from "./WheelPicker"

export function NumberPicker({
  label,
  value,
  min,
  max,
  unit,
  decreaseLabel,
  increaseLabel,
  onChange,
  disabled = false,
}: {
  label: string
  value: number
  min: number
  max: number
  unit: string
  decreaseLabel: string
  increaseLabel: string
  onChange: (value: number) => void
  disabled?: boolean
}) {
  const { colors } = useAppTheme().theme
  const values = useMemo(
    () => Array.from({ length: Math.max(0, max - min + 1) }, (_, index) => min + index),
    [min, max],
  )
  const current = Math.min(max, Math.max(min, value))
  const nudge = (delta: number) => {
    const next = Math.min(max, Math.max(min, current + delta))
    if (next !== current) onChange(next)
  }
  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text text={label} preset="bold" />
        <Text text={`${current} ${unit}`} preset="bold" />
      </View>
      <View style={styles.controls}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${decreaseLabel} ${label}`}
          accessibilityState={{ disabled: disabled || current <= min }}
          disabled={disabled || current <= min}
          hitSlop={8}
          onPress={() => nudge(-1)}
          style={[styles.step, { borderColor: colors.border }]}
        >
          <Feather name="minus" size={18} color={colors.text} />
        </Pressable>
        <WheelPicker
          label={label}
          values={values}
          value={current}
          onChange={onChange}
          disabled={disabled}
          style={styles.wheel}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${increaseLabel} ${label}`}
          accessibilityState={{ disabled: disabled || current >= max }}
          disabled={disabled || current >= max}
          hitSlop={8}
          onPress={() => nudge(1)}
          style={[styles.step, { borderColor: colors.border }]}
        >
          <Feather name="plus" size={18} color={colors.text} />
        </Pressable>
      </View>
      <View style={styles.scale}>
        <Text text={String(min)} />
        <Text text={String(max)} />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { gap: 8 },
  controls: { alignItems: "center", flexDirection: "row", gap: 8 },
  header: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
  scale: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 52 },
  step: {
    alignItems: "center",
    borderRadius: 8,
    borderWidth: 1,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  wheel: { flex: 1 },
})
