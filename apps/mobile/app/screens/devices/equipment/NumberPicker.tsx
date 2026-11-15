import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { Pressable, ScrollView, StyleSheet, View } from "react-native"
import { Feather } from "@expo/vector-icons"

import { Text } from "@/components/Text"
import { useAppTheme } from "@/theme/context"

const ITEM_WIDTH = 56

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
  const [width, setWidth] = useState(0)
  const [contentWidth, setContentWidth] = useState(0)
  const scroller = useRef<ScrollView>(null)
  const values = useMemo(
    () => Array.from({ length: Math.max(0, max - min + 1) }, (_, index) => min + index),
    [min, max],
  )
  const current = Math.min(max, Math.max(min, value))
  const index = Math.max(0, values.indexOf(current))
  const horizontalPadding = Math.max(0, (width - ITEM_WIDTH) / 2)
  const expectedContentWidth = values.length * ITEM_WIDTH + horizontalPadding * 2
  useLayoutEffect(() => {
    // A scroll before native content layout can be clamped to the old bounds.
    // Recenter only after both the viewport and its padded content are ready.
    if (width <= 0 || contentWidth < expectedContentWidth - 1) return
    const offset = index * ITEM_WIDTH
    const center = () => scroller.current?.scrollTo({ x: offset, animated: false })
    center()
    // Modal windows can attach their native scroll view one frame after layout.
    const frame = requestAnimationFrame(center)
    return () => cancelAnimationFrame(frame)
  }, [width, contentWidth, expectedContentWidth, index])
  const settle = (offset: number) => {
    const next = values[Math.min(values.length - 1, Math.max(0, Math.round(offset / ITEM_WIDTH)))]
    if (next != null && next !== current) onChange(next)
  }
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
        <View style={[styles.window, { borderColor: colors.border }]}>
          <ScrollView
            ref={scroller}
            horizontal
            onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
            onContentSizeChange={(nextWidth) => setContentWidth(nextWidth)}
            contentInsetAdjustmentBehavior="never"
            decelerationRate="fast"
            scrollEnabled={!disabled}
            showsHorizontalScrollIndicator={false}
            snapToInterval={ITEM_WIDTH}
            contentContainerStyle={[styles.content, { paddingHorizontal: horizontalPadding }]}
            onMomentumScrollEnd={(event) => settle(event.nativeEvent.contentOffset.x)}
          >
            {values.map((item) => (
              <Pressable
                key={item}
                accessibilityRole="button"
                accessibilityLabel={`${label} ${item}`}
                accessibilityState={{ selected: item === current, disabled }}
                disabled={disabled}
                onPress={() => onChange(item)}
                style={styles.item}
              >
                <Text
                  text={String(item)}
                  preset={item === current ? "bold" : "default"}
                  style={{ color: item === current ? colors.tint : colors.textDim }}
                />
              </Pressable>
            ))}
          </ScrollView>
          <View
            pointerEvents="none"
            accessible={false}
            style={[styles.selection, { borderColor: colors.tint }]}
          />
        </View>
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
  content: { alignItems: "center" },
  controls: { alignItems: "center", flexDirection: "row", gap: 8 },
  header: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
  item: { alignItems: "center", height: 46, justifyContent: "center", width: ITEM_WIDTH },
  scale: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 52 },
  selection: {
    borderRadius: 8,
    borderWidth: 2,
    bottom: 3,
    left: "50%",
    marginLeft: -ITEM_WIDTH / 2,
    position: "absolute",
    top: 3,
    width: ITEM_WIDTH,
  },
  step: {
    alignItems: "center",
    borderRadius: 8,
    borderWidth: 1,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  window: { borderRadius: 8, borderWidth: 1, flex: 1, height: 48, overflow: "hidden" },
})
