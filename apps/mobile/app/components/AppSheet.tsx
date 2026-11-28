import { useEffect, useRef, useState, type ReactNode, type Ref } from "react"
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native"
import { BlurTargetView, BlurView } from "expo-blur"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { useAppTheme } from "@/theme/context"

import { GestureRoot } from "./GestureRoot"
import { BLUR_INTENSITY, useModalBackdrop } from "./ModalBackdrop"
import { SwipeDownPanel } from "./SwipeDownSheet"
import { Text } from "./Text"

/** Shared bottom-sheet shell for device, extraction and settings modals. */
export function AppSheet({
  visible = true,
  title,
  onClose,
  children,
  headerLeading,
  headerActions,
  footer,
  error,
  toast,
  scroll = true,
  scrollRef,
  contentContainerStyle,
  panelStyle,
  disabled = false,
  overlay,
}: {
  visible?: boolean
  title: string
  onClose: () => void
  children: ReactNode
  headerLeading?: ReactNode
  headerActions?: ReactNode
  footer?: ReactNode
  error?: string
  toast?: string
  scroll?: boolean
  scrollRef?: Ref<ScrollView>
  contentContainerStyle?: StyleProp<ViewStyle>
  panelStyle?: StyleProp<ViewStyle>
  disabled?: boolean
  overlay?: ReactNode
}) {
  const { colors } = useAppTheme().theme
  const insets = useSafeAreaInsets()
  const backdrop = useModalBackdrop()
  const { show, hide, setBlurProgress } = backdrop
  const sheetTarget = useRef<View | null>(null)
  const [sheetHeight, setSheetHeight] = useState(0)
  useEffect(() => {
    if (!visible) return
    show()
    return hide
  }, [hide, show, visible])
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <GestureRoot>
        <View style={styles.fill}>
          <BlurTargetView ref={sheetTarget} style={styles.fill}>
            <View style={[styles.backdrop, { paddingTop: insets.top + 12 }]}>
              <Pressable
                accessible={false}
                onPress={onClose}
                style={StyleSheet.absoluteFill}
                testID="sheet-scrim"
              />
              <SwipeDownPanel
                onClose={onClose}
                accessibilityElementsHidden={!!overlay}
                importantForAccessibility={overlay ? "no-hide-descendants" : "auto"}
                disabled={disabled || !!overlay}
                handleColor={colors.border}
                onBlurProgress={setBlurProgress}
                onMeasuredHeight={setSheetHeight}
                header={
                  <View style={styles.header}>
                    {headerLeading}
                    <Text text={title} preset="bold" size="lg" style={styles.title} />
                    <View style={styles.headerActions}>{headerActions}</View>
                  </View>
                }
                style={[
                  styles.panel,
                  {
                    backgroundColor: colors.background,
                    borderColor: colors.border,
                    paddingBottom: Math.max(32, 24 + insets.bottom),
                  },
                  panelStyle,
                ]}
              >
                {error && (
                  <Text text={error} accessibilityRole="alert" style={{ color: colors.error }} />
                )}
                {scroll ? (
                  <ScrollView
                    ref={scrollRef}
                    contentContainerStyle={[styles.content, contentContainerStyle]}
                    keyboardShouldPersistTaps="handled"
                  >
                    {children}
                  </ScrollView>
                ) : (
                  <View style={[styles.bodyFill, contentContainerStyle]}>{children}</View>
                )}
                {footer && <View style={styles.footer}>{footer}</View>}
              </SwipeDownPanel>
            </View>
          </BlurTargetView>
          {overlay && (
            <BlurView
              blurMethod="dimezisBlurViewSdk31Plus"
              blurTarget={sheetTarget}
              intensity={BLUR_INTENSITY}
              pointerEvents="none"
              style={[styles.overlayBlur, { height: sheetHeight }]}
              tint="default"
            />
          )}
          {overlay}
          {toast && !overlay && (
            <View
              pointerEvents="none"
              style={[
                styles.toast,
                {
                  backgroundColor: colors.tintInactive,
                  borderColor: `${colors.tint}66`,
                  bottom: Math.max(40, 32 + insets.bottom),
                },
              ]}
            >
              <Text text={toast} accessibilityRole="alert" style={{ color: colors.tint }} />
            </View>
          )}
        </View>
      </GestureRoot>
    </Modal>
  )
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "flex-end" },
  bodyFill: { flex: 1, minHeight: 0 },
  content: { gap: 16, paddingBottom: 32 },
  fill: { flex: 1 },
  footer: { paddingTop: 12 },
  header: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    marginBottom: 16,
  },
  headerActions: { alignItems: "center", flexDirection: "row", gap: 8 },
  overlayBlur: { bottom: 0, left: 0, position: "absolute", right: 0 },
  panel: {
    borderBottomWidth: 0,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: 1,
    maxHeight: "90%",
    overflow: "hidden",
    paddingHorizontal: 24,
    paddingTop: 18,
  },
  title: { flex: 1 },
  toast: {
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    left: 24,
    opacity: 0.94,
    paddingHorizontal: 16,
    paddingVertical: 12,
    position: "absolute",
    right: 24,
  },
})
