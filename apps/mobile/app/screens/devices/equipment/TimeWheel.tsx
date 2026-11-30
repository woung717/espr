import { useMemo } from "react"
import { StyleSheet, View } from "react-native"

import { WheelPicker } from "@/components/WheelPicker"

function padded(value: number) {
  return String(value).padStart(2, "0")
}

/** Horizontal roulette used for the hour and minute columns. */
export function TimeWheel({
  label,
  value,
  max,
  onChange,
  disabled = false,
  testID,
}: {
  label: string
  value: number
  max: number
  onChange: (value: number) => void
  disabled?: boolean
  testID?: string
}) {
  const values = useMemo(
    () => Array.from({ length: Math.max(0, max + 1) }, (_, index) => index),
    [max],
  )
  const current = Math.min(max, Math.max(0, value))
  const nudge = (delta: number) => {
    if (disabled) return
    const next = Math.min(max, Math.max(0, current + delta))
    if (next !== current) onChange(next)
  }
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      accessibilityValue={{ min: 0, max, now: current, text: padded(current) }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === "increment") nudge(1)
        else if (event.nativeEvent.actionName === "decrement") nudge(-1)
      }}
      style={styles.wrapper}
      testID={testID}
    >
      <WheelPicker
        label={label}
        values={values}
        value={current}
        onChange={onChange}
        disabled={disabled}
        formatValue={padded}
        testID={testID ? `${testID}-window` : undefined}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  wrapper: { width: "100%" },
})
