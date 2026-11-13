import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from "react-native"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { useAppTheme } from "@/theme/context"

import { Field, styles, type ControlProps } from "./controls"

export function PresetNameDialog({
  t,
  error,
  name,
  pending,
  onChange,
  onCancel,
  onSave,
}: {
  t: ControlProps["t"]
  error?: string
  name: string
  pending: boolean
  onChange: (value: string) => void
  onCancel: () => void
  onSave: () => void
}) {
  const { colors } = useAppTheme().theme
  return (
    <Modal
      transparent
      visible
      animationType="fade"
      onRequestClose={() => {
        if (!pending) onCancel()
      }}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={dialogStyles.backdrop}
      >
        <Pressable
          accessible={false}
          disabled={pending}
          onPress={onCancel}
          style={[
            StyleSheet.absoluteFill,
            dialogStyles.scrim,
            { backgroundColor: colors.palette.neutral900 },
          ]}
        />
        <View
          accessibilityViewIsModal
          style={[dialogStyles.panel, { backgroundColor: colors.background }]}
        >
          <Text text={t.savePreset} preset="subheading" />
          {error && <Text text={error} accessibilityRole="alert" style={{ color: colors.error }} />}
          <Field
            label={t.presetName}
            value={name}
            onChange={onChange}
            numericInput={false}
            disabled={pending}
            autoFocus
          />
          <View style={styles.row}>
            <Button text={t.cancel} disabled={pending} onPress={onCancel} />
            <Button text={t.confirmSave} disabled={pending || !name.trim()} onPress={onSave} />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

const dialogStyles = StyleSheet.create({
  backdrop: { alignItems: "center", flex: 1, justifyContent: "center", padding: 24 },
  panel: { borderRadius: 20, gap: 16, maxWidth: 420, padding: 24, width: "100%" },
  scrim: { opacity: 0.45 },
})
