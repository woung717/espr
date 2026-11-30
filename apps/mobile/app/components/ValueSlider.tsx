import { useCallback, useMemo, useRef, useState } from "react"
import { StyleSheet, View } from "react-native"
import { Gesture, GestureDetector } from "react-native-gesture-handler"

import { Text } from "@/components/Text"
import { useAppTheme } from "@/theme/context"

const TRACK_INSET = 10

export function ValueSlider({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  onCommit,
  disabled = false,
  valueText = String(value),
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  onChange: (value: number) => void
  /** Fires once when the touch is released, so a drag sends a single setting write. */
  onCommit?: (value: number) => void
  disabled?: boolean
  valueText?: string
}) {
  const { colors } = useAppTheme().theme
  const [width, setWidth] = useState(0)
  const gestureStart = useRef<number | null>(null)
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
  // Gesture callbacks outlive a render, so read the latest track and value from a ref.
  const latest = useRef({ disabled, high, low, onCommit, onChange, span, step, value, width })
  latest.current = { disabled, high, low, onCommit, onChange, span, step, value, width }
  const valueAt = useCallback((x: number) => {
    const { width, low, high, span, step } = latest.current
    if (width <= 0 || !Number.isFinite(x)) return null
    const position = Math.min(width, Math.max(0, x - TRACK_INSET))
    const raw = low + (position / width) * span
    return Math.min(high, Math.max(low, low + Math.round((raw - low) / step) * step))
  }, [])
  const preview = useCallback(
    (x: number) => {
      const { disabled, value, onChange } = latest.current
      if (disabled) return
      const next = valueAt(x)
      if (next != null && next !== value) onChange(next)
    },
    [valueAt],
  )
  const commit = useCallback(
    (x: number) => {
      const start = gestureStart.current
      gestureStart.current = null
      const { disabled, value, onChange, onCommit } = latest.current
      if (disabled) return
      const next = valueAt(x)
      if (next == null) return
      if (next !== value) onChange(next)
      if (start != null && next !== start) onCommit?.(next)
    },
    [valueAt],
  )
  const cancel = useCallback(() => {
    const start = gestureStart.current
    gestureStart.current = null
    if (start != null) latest.current.onChange(start)
  }, [])
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .withTestId("value-slider-gesture")
        .enabled(!disabled)
        // Track the finger from touch-down and keep receiving moves above and below the track.
        .minDistance(0)
        .shouldCancelWhenOutside(false)
        .runOnJS(true)
        .onStart((event) => {
          gestureStart.current = latest.current.value
          preview(event.x)
        })
        .onUpdate((event) => preview(event.x))
        .onEnd((event, success) => {
          if (success) commit(event.x)
        })
        .onFinalize((_event, success) => {
          if (!success) cancel()
        }),
    [cancel, commit, disabled, preview],
  )
  const tap = useMemo(
    () =>
      Gesture.Tap()
        .withTestId("value-slider-tap")
        .enabled(!disabled)
        .runOnJS(true)
        .onEnd((event, success) => {
          if (!success) return
          gestureStart.current = latest.current.value
          commit(event.x)
        }),
    [commit, disabled],
  )
  const gesture = useMemo(() => Gesture.Exclusive(pan, tap), [pan, tap])
  const nudge = (delta: number) => {
    const next = Math.min(high, Math.max(low, value + delta * step))
    if (next === value) return
    onChange(next)
    onCommit?.(next)
  }
  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text text={label} preset="bold" />
        <Text text={valueText} preset="bold" style={{ color: colors.tint }} />
      </View>
      <GestureDetector gesture={gesture}>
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
          style={styles.touch}
        >
          <View
            onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
            style={styles.trackArea}
            testID="slider-track-area"
          >
            <View pointerEvents="none" style={[styles.track, { backgroundColor: colors.border }]}>
              <View
                style={[styles.fill, { backgroundColor: colors.tint, width: `${ratio * 100}%` }]}
              />
            </View>
            {stops.map((stop, index) => (
              <View
                key={stop}
                pointerEvents="none"
                accessible={false}
                style={[
                  styles.tick,
                  (index === 0 || index === stops.length - 1 || index % 5 === 0) &&
                    styles.majorTick,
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
        </View>
      </GestureDetector>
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
  scale: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: -12,
    paddingHorizontal: TRACK_INSET,
  },
  thumb: {
    borderRadius: 10,
    height: 20,
    marginLeft: -10,
    position: "absolute",
    top: 10,
    width: 20,
  },
  tick: { height: 8, marginLeft: -0.5, position: "absolute", top: 16, width: 1 },
  touch: { height: 40 },
  track: { borderRadius: 2, height: 4 },
  trackArea: { height: 40, justifyContent: "center", marginHorizontal: TRACK_INSET },
})
