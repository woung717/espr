import { useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native"

import { Text } from "@/components/Text"
import { useAppTheme } from "@/theme/context"

export const WHEEL_ITEM_WIDTH = 56
export const TIME_WHEEL_HEIGHT = 48

/** Centered horizontal roulette shared by NumberPicker and TimeWheel. */
export function WheelPicker({
  label,
  values,
  value,
  onChange,
  disabled = false,
  formatValue = (item) => String(item),
  style,
  testID,
}: {
  label: string
  values: readonly number[]
  value: number
  onChange: (value: number) => void
  disabled?: boolean
  formatValue?: (value: number) => string
  style?: StyleProp<ViewStyle>
  testID?: string
}) {
  const { colors } = useAppTheme().theme
  const [width, setWidth] = useState(0)
  const [contentWidth, setContentWidth] = useState(0)
  const scroller = useRef<ScrollView>(null)
  const current = useMemo(() => {
    const index = values.indexOf(value)
    return index >= 0 ? values[index] : values[0]
  }, [values, value])
  const index = Math.max(0, values.indexOf(current))
  const horizontalPadding = Math.max(0, (width - WHEEL_ITEM_WIDTH) / 2)
  const expectedContentWidth = values.length * WHEEL_ITEM_WIDTH + horizontalPadding * 2
  useLayoutEffect(() => {
    // A scroll before native content layout can be clamped to the old bounds.
    // Recenter only after both the viewport and its padded content are ready.
    if (width <= 0 || contentWidth < expectedContentWidth - 1) return
    const offset = index * WHEEL_ITEM_WIDTH
    const center = () => scroller.current?.scrollTo({ x: offset, animated: false })
    center()
    // Modal windows can attach their native scroll view one frame after layout.
    const frame = requestAnimationFrame(center)
    return () => cancelAnimationFrame(frame)
  }, [width, contentWidth, expectedContentWidth, index])
  const settle = (offset: number) => {
    if (disabled) return
    const next =
      values[Math.min(values.length - 1, Math.max(0, Math.round(offset / WHEEL_ITEM_WIDTH)))]
    if (next != null && next !== current) onChange(next)
  }
  return (
    <View
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={[styles.window, style, { borderColor: colors.border }]}
      testID={testID}
    >
      <ScrollView
        ref={scroller}
        horizontal
        onContentSizeChange={(nextWidth) => setContentWidth(nextWidth)}
        contentInsetAdjustmentBehavior="never"
        decelerationRate="fast"
        scrollEnabled={!disabled}
        showsHorizontalScrollIndicator={false}
        snapToInterval={WHEEL_ITEM_WIDTH}
        contentContainerStyle={[styles.content, { paddingHorizontal: horizontalPadding }]}
        onMomentumScrollEnd={(event) => settle(event.nativeEvent.contentOffset.x)}
      >
        {values.map((item) => (
          <Pressable
            key={item}
            accessibilityRole="button"
            accessibilityLabel={`${label} ${formatValue(item)}`}
            accessibilityState={{ selected: item === current, disabled }}
            disabled={disabled}
            onPress={() => onChange(item)}
            style={styles.item}
          >
            <Text
              text={formatValue(item)}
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
  )
}

const styles = StyleSheet.create({
  content: { alignItems: "center" },
  item: {
    alignItems: "center",
    height: 46,
    justifyContent: "center",
    width: WHEEL_ITEM_WIDTH,
  },
  selection: {
    borderRadius: 8,
    borderWidth: 2,
    bottom: 3,
    left: "50%",
    marginLeft: -WHEEL_ITEM_WIDTH / 2,
    position: "absolute",
    top: 3,
    width: WHEEL_ITEM_WIDTH,
  },
  window: {
    borderRadius: 8,
    borderWidth: 1,
    height: TIME_WHEEL_HEIGHT,
    overflow: "hidden",
    width: "100%",
  },
})
