import { Pressable, StyleSheet, View } from "react-native"
import { temperatureFromWire } from "@espr/happygo-ble"
import { Feather } from "@expo/vector-icons"

import { Text } from "@/components/Text"
import type { translationsFor } from "@/i18n"
import type { MachinePreset } from "@/services/devices/types"
import { useAppTheme } from "@/theme/context"

export function MachinePresetList({
  presets,
  t,
  disabled,
  hint,
  onApply,
  onRemove,
}: {
  presets: MachinePreset[]
  t: ReturnType<typeof translationsFor>["equipment"]
  disabled: boolean
  hint?: string
  onApply: (presetId: string) => void
  onRemove: (presetId: string) => void
}) {
  const { colors } = useAppTheme().theme
  return (
    <View style={presetStyles.list}>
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
              style={[
                presetStyles.card,
                { backgroundColor: colors.surface, borderColor: colors.border },
              ]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${t.loadPreset}: ${preset.name}`}
                accessibilityState={{ disabled }}
                disabled={disabled}
                onPress={() => onApply(preset.id)}
                style={[presetStyles.item, disabled && presetStyles.disabled]}
              >
                <View style={presetStyles.header}>
                  <Text text={preset.name} preset="bold" style={presetStyles.name} />
                  <Feather name="chevron-right" size={18} color={colors.tint} />
                </View>
                <Text
                  text={`${temperatureFromWire(preset.wire, preset.unit)} °${fahrenheit ? "F" : "C"} · ${t.pressure} ${work.pressure}`}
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
                style={[presetStyles.remove, disabled && presetStyles.disabled]}
              >
                <Feather name="trash-2" size={18} color={colors.error} />
              </Pressable>
            </View>
          )
        })}
    </View>
  )
}

const presetStyles = StyleSheet.create({
  card: { alignItems: "center", borderRadius: 18, borderWidth: 1, flexDirection: "row" },
  disabled: { opacity: 0.45 },
  header: { alignItems: "center", flexDirection: "row", gap: 8 },
  item: { flex: 1, gap: 6, padding: 16 },
  list: { gap: 12 },
  name: { flex: 1 },
  remove: { alignItems: "center", height: 44, justifyContent: "center", marginRight: 8, width: 44 },
})
