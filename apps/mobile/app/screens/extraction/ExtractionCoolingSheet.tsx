import { ActivityIndicator, StyleSheet, View } from "react-native"

import { AppSheet } from "@/components/AppSheet"
import { Text } from "@/components/Text"
import { translationsFor } from "@/i18n"
import { useAppTheme } from "@/theme/context"

/**
 * Non-dismissible sheet shown while a heated automatic start waits for residual
 * machine heat to fall to the recipe target. The start request continues behind
 * it; leaving the foreground aborts that request in the session.
 */
export function ExtractionCoolingSheet({
  korean,
  temperatureText,
  temperatureUnit,
  targetTemperatureText,
}: {
  korean: boolean
  temperatureText: string | number
  temperatureUnit: string
  targetTemperatureText: string
}) {
  const { colors } = useAppTheme().theme
  const t = translationsFor(korean ? "ko" : "en").extraction
  return (
    <AppSheet title={t.progress} onClose={() => {}} disabled>
      <View style={styles.content}>
        <View style={styles.waiting}>
          <ActivityIndicator color={colors.tint} accessibilityLabel={t.waitingForCooling} />
          <Text
            testID="automatic-cooling"
            text={t.waitingForCooling}
            preset="bold"
            style={styles.centered}
          />
        </View>
        <View
          style={[
            styles.metrics,
            { borderTopColor: colors.border, borderBottomColor: colors.border },
          ]}
        >
          <View style={styles.metric}>
            <Text text={t.temperature} size="xxs" style={{ color: colors.textDim }} />
            <Text
              testID="automatic-cooling-temperature"
              text={`${temperatureText}°${temperatureUnit}`}
              weight="semiBold"
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
              style={styles.metricValue}
            />
          </View>
          <View style={[styles.divider, { backgroundColor: colors.border }]} />
          <View style={styles.metric}>
            <Text text={t.extractionTemperature} size="xxs" style={{ color: colors.textDim }} />
            <Text
              testID="automatic-cooling-target-temperature"
              text={targetTemperatureText}
              weight="semiBold"
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
              style={styles.metricValue}
            />
          </View>
        </View>
        <Text text={t.foreground} size="xs" style={[styles.centered, { color: colors.textDim }]} />
      </View>
    </AppSheet>
  )
}

const styles = StyleSheet.create({
  centered: { textAlign: "center" },
  content: { gap: 14 },
  divider: { alignSelf: "stretch", width: StyleSheet.hairlineWidth },
  metric: { alignItems: "center", flex: 1, gap: 2, minWidth: 0 },
  metricValue: { fontSize: 24, letterSpacing: -0.8, lineHeight: 30 },
  metrics: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    paddingVertical: 10,
  },
  waiting: { alignItems: "center", gap: 10 },
})
