import { useEffect, useRef, useState } from "react"
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, View } from "react-native"
import { Feather } from "@expo/vector-icons"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { useAppTheme } from "@/theme/context"

import { MACHINE_MODELS, SCALE_MODELS, type SessionSnapshot } from "../../../modules/device-session"

type Labels = Record<
  | "addMachine"
  | "addScale"
  | "close"
  | "scan"
  | "scanning"
  | "none"
  | "select"
  | "save"
  | "connecting"
  | "pairing"
  | "verifying"
  | "failed",
  string
>

export function RegistrationModal({
  category,
  state,
  busy,
  labels: t,
  onClose,
  onScan,
  onRegister,
}: {
  category: "machine" | "scale"
  state: SessionSnapshot
  busy: boolean
  labels: Labels
  onClose: () => void
  onScan: () => Promise<void>
  onRegister: (id: string) => void
}) {
  const { colors } = useAppTheme().theme
  const insets = useSafeAreaInsets()
  const scan = useRef(onScan)
  scan.current = onScan
  const [startingScan, setStartingScan] = useState(true)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    void scan.current().finally(() => {
      if (mounted.current) setStartingScan(false)
    })
    return () => {
      mounted.current = false
    }
  }, [])
  const searching = startingScan || state.scanning
  const models: readonly string[] = category === "machine" ? MACHINE_MODELS : SCALE_MODELS
  const candidates = state.candidates.filter(
    (candidate) =>
      !state.devices.some((device) => device.registered && device.id === candidate.id) &&
      candidate.models.some((model) => models.includes(model)),
  )
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={[styles.backdrop, { paddingBottom: Math.max(20, insets.bottom) }]}>
        <Pressable
          accessible={false}
          onPress={onClose}
          style={[styles.scrim, { backgroundColor: colors.palette.neutral900 }]}
        />
        <View
          style={[styles.panel, { backgroundColor: colors.background }]}
          accessibilityViewIsModal
        >
          <View style={styles.handleRow}>
            <View style={[styles.handle, { backgroundColor: colors.border }]} />
          </View>
          <View style={styles.header}>
            <View style={styles.heading}>
              <Feather name="bluetooth" size={22} color={colors.tint} />
              <Text
                text={category === "machine" ? t.addMachine : t.addScale}
                preset="subheading"
                style={styles.title}
              />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.close}
              hitSlop={8}
              onPress={onClose}
              style={[styles.close, { borderColor: colors.border }]}
            >
              <Feather name="x" size={20} color={colors.textDim} />
            </Pressable>
          </View>
          <Text text={t.select} size="sm" style={{ color: colors.textDim }} />
          <ScrollView contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled">
            {candidates.map((candidate) => {
              const device = state.devices.find((item) => item.id === candidate.id)
              const joining =
                device && ["connecting", "pairing", "verifying"].includes(device.state)
              return (
                <View key={candidate.id} style={[styles.device, { borderColor: colors.border }]}>
                  <View style={styles.deviceHeading}>
                    <Feather
                      name={category === "machine" ? "coffee" : "bluetooth"}
                      size={22}
                      color={colors.textDim}
                    />
                    <Text text={candidate.name} preset="bold" style={styles.title} />
                    {joining && <ActivityIndicator color={colors.tint} />}
                  </View>
                  {joining ? (
                    <Text
                      text={t[device.state as "connecting" | "pairing" | "verifying"]}
                      accessibilityRole="progressbar"
                      style={{ color: colors.textDim }}
                    />
                  ) : (
                    <>
                      {device?.state === "failed" && (
                        <Text text={t.failed} size="sm" style={{ color: colors.textDim }} />
                      )}
                      <Button
                        text={t.save}
                        disabled={busy || startingScan}
                        onPress={() => onRegister(candidate.id)}
                      />
                    </>
                  )}
                </View>
              )
            })}
            {!candidates.length && (
              <View style={styles.empty}>
                {searching ? (
                  <ActivityIndicator size="large" color={colors.tint} />
                ) : (
                  <Feather name="bluetooth" size={36} color={colors.textDim} />
                )}
                <Text
                  text={searching ? t.scanning : t.none}
                  style={[styles.emptyText, { color: colors.textDim }]}
                  accessibilityRole={searching ? "progressbar" : undefined}
                />
              </View>
            )}
          </ScrollView>
          {!searching && candidates.length === 0 && (
            <Button
              text={t.scan}
              disabled={busy}
              onPress={() => {
                setStartingScan(true)
                void scan.current().finally(() => {
                  if (mounted.current) setStartingScan(false)
                })
              }}
            />
          )}
        </View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "flex-end", paddingHorizontal: 16, paddingTop: 48 },
  close: {
    alignItems: "center",
    borderRadius: 20,
    borderWidth: 1,
    height: 36,
    justifyContent: "center",
    width: 36,
  },
  device: { borderRadius: 16, borderWidth: 1, gap: 14, padding: 16 },
  deviceHeading: { alignItems: "center", flexDirection: "row", gap: 12 },
  empty: { alignItems: "center", gap: 20, paddingHorizontal: 16, paddingVertical: 36 },
  emptyText: { textAlign: "center" },
  handle: { borderRadius: 2, height: 4, width: 36 },
  handleRow: { alignItems: "center" },
  header: { alignItems: "center", flexDirection: "row", gap: 12, justifyContent: "space-between" },
  heading: { alignItems: "center", flex: 1, flexDirection: "row", gap: 10 },
  list: { gap: 12, paddingVertical: 8 },
  panel: { borderRadius: 24, flexShrink: 1, gap: 16, maxHeight: "90%", padding: 20 },
  scrim: { ...StyleSheet.absoluteFillObject, opacity: 0.45 },
  title: { flexShrink: 1 },
})
