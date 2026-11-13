import { useRef, useState } from "react"
import { Modal, Pressable, StyleSheet, useWindowDimensions, View } from "react-native"
import { Feather } from "@expo/vector-icons"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { Text } from "@/components/Text"
import { useAppTheme } from "@/theme/context"

type MenuItem = {
  label: string
  icon: keyof typeof Feather.glyphMap
  disabled?: boolean
  destructive?: boolean
  onPress: () => void
}

export function DeviceCardMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const { colors } = useAppTheme().theme
  const { width, height } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const trigger = useRef<View>(null)
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState({ x: width - 64, y: insets.top + 100, height: 40 })
  const measure = () =>
    trigger.current?.measureInWindow((x, y, _width, triggerHeight) => {
      setAnchor({ x, y, height: triggerHeight })
    })
  const menuWidth = Math.min(250, width - 32)
  const menuHeight = items.length * 50 + 12
  const below = anchor.y + anchor.height + 6
  const top = Math.max(insets.top + 8, Math.min(below, height - insets.bottom - menuHeight - 8))
  return (
    <>
      <Pressable
        ref={trigger}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        onLayout={measure}
        hitSlop={8}
        onPress={() => {
          measure()
          setOpen(true)
        }}
        style={styles.trigger}
      >
        <Feather name="more-vertical" size={22} color={colors.text} />
      </Pressable>
      <Modal
        visible={open}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setOpen(false)}
      >
        <View style={styles.overlay}>
          <Pressable
            accessible={false}
            style={StyleSheet.absoluteFillObject}
            onPress={() => setOpen(false)}
          />
          <View
            accessibilityViewIsModal
            style={[
              styles.menu,
              {
                top,
                left: Math.max(16, Math.min(anchor.x + 40 - menuWidth, width - menuWidth - 16)),
                width: menuWidth,
                backgroundColor: colors.background,
                borderColor: colors.border,
                shadowColor: colors.palette.neutral900,
              },
            ]}
          >
            {items.map((item) => {
              const color = item.disabled
                ? colors.textDim
                : item.destructive
                  ? colors.error
                  : colors.text
              return (
                <Pressable
                  key={item.label}
                  accessibilityRole="button"
                  accessibilityLabel={item.label}
                  accessibilityState={{ disabled: !!item.disabled }}
                  disabled={item.disabled}
                  onPress={() => {
                    setOpen(false)
                    item.onPress()
                  }}
                  style={({ pressed }) => [
                    styles.item,
                    { opacity: item.disabled ? 0.45 : pressed ? 0.6 : 1 },
                  ]}
                >
                  <Feather name={item.icon} size={18} color={color} />
                  <Text text={item.label} style={{ color }} />
                </Pressable>
              )
            })}
          </View>
        </View>
      </Modal>
    </>
  )
}

const styles = StyleSheet.create({
  item: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    minHeight: 50,
    paddingHorizontal: 16,
  },
  menu: {
    borderRadius: 16,
    borderWidth: 1,
    elevation: 8,
    paddingVertical: 6,
    position: "absolute",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 12,
  },
  overlay: { flex: 1 },
  trigger: {
    alignItems: "center",
    borderRadius: 8,
    height: 40,
    justifyContent: "center",
    width: 40,
  },
})
