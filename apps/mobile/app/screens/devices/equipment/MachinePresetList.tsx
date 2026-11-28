import { Pressable, StyleSheet, View } from "react-native"
import { Feather } from "@expo/vector-icons"

import { Text } from "@/components/Text"
import { useAppTheme } from "@/theme/context"

import { temperature, type ControlProps } from "./controls"
import type { MachinePreset } from "../../../../modules/device-session/types"

export function MachinePresetList({
  presets,
  t,
  disabled,
  hint,
  onApply,
  onRemove,
}: {
  presets: MachinePreset[]
  t: ControlProps["t"]
  disabled: boolean
  hint?: string
  onApply: (presetId: string) => void
  onRemove: (presetId: string) => void
}) {
  const { colors } = useAppTheme().theme
  return (
    <View style={styles.list}>
      <Text text={hint ?? t.presetHint} size="xs" style={{ color: colors.textDim }} />
      {!presets.length && <Text text={t.noPresets} />}
      {[...presets]
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .map((preset) => {
          const fahrenheit = preset.unit === "fahrenheit"
          const work = preset.parameters
          return (
            <View
              key={preset.id}
              style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${t.loadPreset}: ${preset.name}`}
                accessibilityState={{ disabled }}
                disabled={disabled}
                onPress={() => onApply(preset.id)}
                style={[styles.item, disabled && styles.disabled]}
              >
                <View style={styles.header}>
                  <Text text={preset.name} preset="bold" style={styles.name} />
                  <Feather name="chevron-right" size={18} color={colors.tint} />
                </View>
                <Text
                  text={`${Math.round(temperature(preset.wire, fahrenheit))} °${fahrenheit ? "F" : "C"} · ${t.pressure} ${work.pressure}`}
                  size="xs"
                  style={{ color: colors.textDim }}
                />
                <Text
                  text={`${t.soaking} ${work.soaking}s · ${t.standstill} ${work.standstill}s${work.extraction == null ? "" : ` · ${t.extraction} ${work.extraction}s`}`}
                  size="xxs"
                  style={{ color: colors.textDim }}
                />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${t.removePreset}: ${preset.name}`}
                accessibilityState={{ disabled }}
                disabled={disabled}
                onPress={() => onRemove(preset.id)}
                style={[styles.remove, disabled && styles.disabled]}
              >
                <Feather name="trash-2" size={18} color={colors.error} />
              </Pressable>
            </View>
          )
        })}
    </View>
  )
}

const styles = StyleSheet.create({
  card: { alignItems: "center", borderRadius: 18, borderWidth: 1, flexDirection: "row" },
  disabled: { opacity: 0.45 },
  header: { alignItems: "center", flexDirection: "row", gap: 8 },
  item: { flex: 1, gap: 6, padding: 16 },
  list: { gap: 12 },
  name: { flex: 1 },
  remove: { alignItems: "center", height: 44, justifyContent: "center", marginRight: 8, width: 44 },
})
