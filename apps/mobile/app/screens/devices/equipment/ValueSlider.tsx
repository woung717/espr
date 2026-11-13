import { useMemo, useState } from "react"
import { StyleSheet, View } from "react-native"

import { Text } from "@/components/Text"
import { useAppTheme } from "@/theme/context"

export function ValueSlider({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  disabled = false,
  valueText = String(value),
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  onChange: (value: number) => void
  disabled?: boolean
  valueText?: string
}) {
  const { colors } = useAppTheme().theme
  const [width, setWidth] = useState(0)
  const low = Math.min(min, max)
  const high = Math.max(min, max)
  const span = high - low || 1
  const stops = useMemo(() => {
    const values = Array.from(
      { length: Math.floor((high - low) / step) + 1 },
      (_, index) => low + index * step,
    )
    if (values[values.length - 1] !== high) values.push(high)
    return values
  }, [low, high, step])
  const ratio = Math.min(1, Math.max(0, (value - low) / span))
  const update = (x: number) => {
    if (disabled || width <= 0 || !Number.isFinite(x)) return
    const position = Math.min(width, Math.max(0, x))
    const raw = low + (position / width) * span
    const clamped = Math.min(high, Math.max(low, low + Math.round((raw - low) / step) * step))
    if (clamped !== value) onChange(clamped)
  }
  const nudge = (delta: number) => {
    const next = Math.min(high, Math.max(low, value + delta * step))
    if (next !== value) onChange(next)
  }
  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text text={label} />
        <Text text={valueText} preset="bold" />
      </View>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityState={{ disabled }}
        accessibilityValue={{ min: low, max: high, now: value, text: valueText }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "increment") nudge(1)
          else if (event.nativeEvent.actionName === "decrement") nudge(-1)
        }}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        onStartShouldSetResponder={() => !disabled}
        onMoveShouldSetResponder={() => !disabled}
        onResponderGrant={(event) => update(event.nativeEvent.locationX)}
        onResponderMove={(event) => update(event.nativeEvent.locationX)}
        style={styles.touch}
      >
        <View pointerEvents="none" style={[styles.track, { backgroundColor: colors.border }]}>
          <View style={[styles.fill, { backgroundColor: colors.tint, width: `${ratio * 100}%` }]} />
        </View>
        {stops.map((stop, index) => (
          <View
            key={stop}
            pointerEvents="none"
            accessible={false}
            style={[
              styles.tick,
              (index === 0 || index === stops.length - 1 || index % 5 === 0) && styles.majorTick,
              {
                backgroundColor: stop <= value ? colors.tint : colors.textDim,
                left: `${((stop - low) / span) * 100}%`,
              },
            ]}
          />
        ))}
        <View
          pointerEvents="none"
          style={[styles.thumb, { backgroundColor: colors.tint, left: `${ratio * 100}%` }]}
        />
      </View>
      <View style={styles.scale}>
        <Text text={String(low)} />
        <Text text={String(high)} />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { gap: 8 },
  fill: { borderRadius: 2, height: 4 },
  header: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
  majorTick: { height: 12, top: 14 },
  scale: { flexDirection: "row", justifyContent: "space-between" },
  thumb: {
    borderRadius: 10,
    height: 20,
    marginLeft: -10,
    position: "absolute",
    top: 10,
    width: 20,
  },
  tick: { height: 8, marginLeft: -0.5, position: "absolute", top: 16, width: 1 },
  touch: { height: 40, justifyContent: "center" },
  track: { borderRadius: 2, height: 4 },
})
