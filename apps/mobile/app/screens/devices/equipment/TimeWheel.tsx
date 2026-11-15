import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { Pressable, ScrollView, StyleSheet, View } from "react-native"

import { Text } from "@/components/Text"
import { useAppTheme } from "@/theme/context"

const ITEM_WIDTH = 56
export const TIME_WHEEL_HEIGHT = 48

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
  const { colors } = useAppTheme().theme
  const [width, setWidth] = useState(0)
  const [contentWidth, setContentWidth] = useState(0)
  const scroller = useRef<ScrollView>(null)
  const values = useMemo(
    () => Array.from({ length: Math.max(0, max + 1) }, (_, index) => index),
    [max],
  )
  const current = Math.min(max, Math.max(0, value))
  const horizontalPadding = Math.max(0, (width - ITEM_WIDTH) / 2)
  const expectedContentWidth = values.length * ITEM_WIDTH + horizontalPadding * 2
  useLayoutEffect(() => {
    if (width <= 0 || contentWidth < expectedContentWidth - 1) return
    const offset = current * ITEM_WIDTH
    const center = () => scroller.current?.scrollTo({ x: offset, animated: false })
    center()
    const frame = requestAnimationFrame(center)
    return () => cancelAnimationFrame(frame)
  }, [contentWidth, current, expectedContentWidth, width])
  const settle = (offset: number) => {
    if (disabled) return
    const next = values[Math.min(max, Math.max(0, Math.round(offset / ITEM_WIDTH)))]
    if (next != null && next !== current) onChange(next)
  }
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
      <View
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        style={[styles.window, { borderColor: colors.border }]}
      >
        <ScrollView
          ref={scroller}
          contentContainerStyle={[styles.content, { paddingHorizontal: horizontalPadding }]}
          contentInsetAdjustmentBehavior="never"
          decelerationRate="fast"
          horizontal
          bounces={false}
          onContentSizeChange={(nextWidth) => setContentWidth(nextWidth)}
          onMomentumScrollEnd={(event) => settle(event.nativeEvent.contentOffset.x)}
          overScrollMode="never"
          scrollEnabled={!disabled}
          showsHorizontalScrollIndicator={false}
          snapToInterval={ITEM_WIDTH}
        >
          {values.map((item) => (
            <Pressable
              key={item}
              accessibilityRole="button"
              accessibilityLabel={`${label} ${padded(item)}`}
              accessibilityState={{ selected: item === current, disabled }}
              disabled={disabled}
              onPress={() => onChange(item)}
              style={styles.item}
            >
              <Text
                text={padded(item)}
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
    </View>
  )
}

const styles = StyleSheet.create({
  content: { alignItems: "center" },
  item: { alignItems: "center", height: 46, justifyContent: "center", width: ITEM_WIDTH },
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
  window: {
    borderRadius: 8,
    borderWidth: 1,
    height: TIME_WHEEL_HEIGHT,
    overflow: "hidden",
    width: "100%",
  },
  wrapper: { width: "100%" },
})
