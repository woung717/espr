import { useCallback, useMemo, useRef, type ReactNode } from "react"
import {
  StyleSheet,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
  type ViewProps,
} from "react-native"
import { Gesture, GestureDetector } from "react-native-gesture-handler"
import Animated, {
  cancelAnimation,
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated"

const SHEET_VELOCITY_THRESHOLD = 0.5
const MIN_DISMISS_DISTANCE = 56
const MAX_DISMISS_DISTANCE = 160
const SPRING = { damping: 20, stiffness: 220, mass: 0.7 }

/**
 * A sheet closes after a deliberate downward drag or a fast downward flick.
 * Releasing while the sheet is moving up always restores it, even when the
 * panel has not fully returned to its resting position yet.
 */
export function shouldDismissSheet(offset: number, velocity: number, distance = 96) {
  "worklet"
  if (offset <= 0) return false
  if (velocity < 0) return false
  if (velocity >= SHEET_VELOCITY_THRESHOLD) return true
  return offset >= distance
}

/** Match the web bottom-sheet convention of closing past roughly a quarter of the panel. */
export function sheetDismissDistance(height: number) {
  "worklet"
  if (height <= 0) return 96
  return Math.min(MAX_DISMISS_DISTANCE, Math.max(MIN_DISMISS_DISTANCE, height * 0.25))
}

/** Fades the backdrop blur as the panel slides down, mirroring the visible area. */
export function sheetBlurProgress(offset: number, height: number) {
  "worklet"
  if (height <= 0) return 1
  return Math.max(0, Math.min(1, 1 - offset / height))
}

export function SwipeDownPanel({
  onClose,
  children,
  header,
  style,
  handleColor,
  accessibilityViewIsModal,
  accessibilityElementsHidden,
  importantForAccessibility,
  onBlurProgress,
  onMeasuredHeight,
  disabled = false,
}: {
  onClose: () => void
  children: ReactNode
  header?: ReactNode
  style?: StyleProp<ViewStyle>
  handleColor: string
  accessibilityViewIsModal?: boolean
  accessibilityElementsHidden?: boolean
  importantForAccessibility?: ViewProps["importantForAccessibility"]
  onBlurProgress?: (progress: number) => void
  onMeasuredHeight?: (height: number) => void
  disabled?: boolean
}) {
  const { height: windowHeight } = useWindowDimensions()
  const translateY = useSharedValue(0)
  const dragOrigin = useSharedValue(0)
  const sheetHeight = useSharedValue(0)
  const reportedProgress = useSharedValue(1)
  const close = useRef(onClose)
  close.current = onClose
  const progressCallback = useRef(onBlurProgress)
  progressCallback.current = onBlurProgress
  const reportProgress = useCallback((progress: number) => {
    progressCallback.current?.(progress)
  }, [])
  useAnimatedReaction(
    () => Math.round(sheetBlurProgress(translateY.value, sheetHeight.value) * 20) / 20,
    (progress) => {
      if (progress === reportedProgress.value) return
      reportedProgress.value = progress
      runOnJS(reportProgress)(progress)
    },
  )
  const closeSheet = useCallback(() => close.current(), [])
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!disabled)
        .onBegin(() => {
          // A new touch can interrupt a dismissal animation and drag the sheet back up.
          cancelAnimation(translateY)
          dragOrigin.value = Math.max(0, translateY.value)
        })
        .onUpdate((event) => {
          translateY.value = Math.max(0, dragOrigin.value + event.translationY)
        })
        .onEnd((event) => {
          const offset = Math.max(0, dragOrigin.value + event.translationY)
          const distance = sheetDismissDistance(sheetHeight.value)
          if (shouldDismissSheet(offset, event.velocityY / 1000, distance)) {
            translateY.value = withTiming(windowHeight, { duration: 200 }, (finished) => {
              if (finished) runOnJS(closeSheet)()
            })
            return
          }
          translateY.value = withSpring(0, SPRING)
        })
        .onFinalize((_event, success) => {
          if (!success) translateY.value = withSpring(0, SPRING)
        }),
    [closeSheet, disabled, dragOrigin, sheetHeight, translateY, windowHeight],
  )
  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }))
  const measure = (event: LayoutChangeEvent) => {
    const { height } = event.nativeEvent.layout
    sheetHeight.value = height
    onMeasuredHeight?.(height)
  }
  return (
    <Animated.View
      accessibilityViewIsModal={accessibilityViewIsModal}
      accessibilityElementsHidden={accessibilityElementsHidden}
      importantForAccessibility={importantForAccessibility}
      onLayout={measure}
      style={[style, animatedStyle]}
    >
      <GestureDetector gesture={pan}>
        <View style={handleStyles.dragRegion} testID="sheet-drag-region">
          <View style={handleStyles.row} testID="sheet-handle">
            <View style={[handleStyles.handle, { backgroundColor: handleColor }]} />
          </View>
          {header}
        </View>
      </GestureDetector>
      {children}
    </Animated.View>
  )
}

const handleStyles = StyleSheet.create({
  dragRegion: { flexShrink: 0 },
  handle: { borderRadius: 2, height: 4, width: 36 },
  row: {
    alignItems: "center",
    // Balance the gap above and below the handle inside the panel's top padding.
    paddingBottom: 18,
    paddingTop: 0,
  },
})
