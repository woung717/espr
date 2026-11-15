import { useRef, type ReactNode } from "react"
import {
  Animated,
  Dimensions,
  PanResponder,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native"

/** A sheet closes after a deliberate downward drag or a fast downward flick. */
export function shouldDismissSheet(dy: number, vy: number, distance = 96) {
  return dy > distance || vy > 0.8
}

export function SwipeDownPanel({
  onClose,
  children,
  style,
  handleColor,
  accessibilityViewIsModal,
  disabled = false,
}: {
  onClose: () => void
  children: ReactNode
  style?: StyleProp<ViewStyle>
  handleColor: string
  accessibilityViewIsModal?: boolean
  disabled?: boolean
}) {
  const translateY = useRef(new Animated.Value(0)).current
  const close = useRef(onClose)
  close.current = onClose
  const closing = useRef(false)
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, gesture) =>
        gesture.dy > 4 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
      onPanResponderMove: (_, gesture) => translateY.setValue(Math.max(0, gesture.dy)),
      onPanResponderRelease: (_, gesture) => {
        if (closing.current) return
        if (shouldDismissSheet(gesture.dy, gesture.vy)) {
          closing.current = true
          Animated.timing(translateY, {
            toValue: Dimensions.get("window").height,
            duration: 180,
            useNativeDriver: true,
          }).start(() => close.current())
          return
        }
        Animated.spring(translateY, {
          toValue: 0,
          damping: 20,
          stiffness: 220,
          mass: 0.7,
          useNativeDriver: true,
        }).start()
      },
      onPanResponderTerminate: () => {
        Animated.spring(translateY, {
          toValue: 0,
          damping: 20,
          stiffness: 220,
          mass: 0.7,
          useNativeDriver: true,
        }).start()
      },
    }),
  ).current
  return (
    <Animated.View
      accessibilityViewIsModal={accessibilityViewIsModal}
      style={[style, { transform: [{ translateY }] }]}
    >
      <View
        {...pan.panHandlers}
        pointerEvents={disabled ? "none" : "auto"}
        style={handleStyles.row}
        testID="sheet-handle"
      >
        <View style={[handleStyles.handle, { backgroundColor: handleColor }]} />
      </View>
      {children}
    </Animated.View>
  )
}

const handleStyles = StyleSheet.create({
  handle: { borderRadius: 2, height: 4, width: 36 },
  row: {
    alignItems: "center",
    marginBottom: -4,
    paddingBottom: 8,
    paddingTop: 8,
  },
})
