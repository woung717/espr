import { useEffect, useRef, useState } from "react"
import { ActivityIndicator, StyleSheet, View } from "react-native"
import { Feather } from "@expo/vector-icons"

import { AppSheet } from "@/components/AppSheet"
import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { useAppTheme } from "@/theme/context"

import { MACHINE_MODELS, SCALE_MODELS, type SessionSnapshot } from "../../../modules/device-session"

type Labels = Record<
  | "addMachine"
  | "addScale"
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
    <AppSheet
      title={category === "machine" ? t.addMachine : t.addScale}
      onClose={onClose}
      contentContainerStyle={styles.list}
      footer={
        !searching && candidates.length === 0 ? (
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
        ) : undefined
      }
    >
      <Text text={t.select} preset="bold" size="sm" style={{ color: colors.textDim }} />
      {candidates.map((candidate) => {
        const device = state.devices.find((item) => item.id === candidate.id)
        const joining = device && ["connecting", "pairing", "verifying"].includes(device.state)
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
    </AppSheet>
  )
}

const styles = StyleSheet.create({
  device: { borderRadius: 16, borderWidth: 1, gap: 14, padding: 16 },
  deviceHeading: { alignItems: "center", flexDirection: "row", gap: 12 },
  empty: { alignItems: "center", gap: 20, paddingHorizontal: 16, paddingVertical: 36 },
  emptyText: { textAlign: "center" },
  list: { gap: 12, paddingTop: 8 },
  title: { flexShrink: 1 },
})
