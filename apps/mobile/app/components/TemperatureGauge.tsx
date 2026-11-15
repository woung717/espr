import { memo } from "react"
import { StyleSheet, View } from "react-native"
import { MaterialCommunityIcons } from "@expo/vector-icons"

import { useAppTheme } from "@/theme/context"

const SIZE = 38
const MAX_CELSIUS = 96

/** A clockwise 0–96 °C gauge, independent of the temperature display unit. */
export const TemperatureGauge = memo(function TemperatureGauge({
  celsius,
  label,
}: {
  celsius: number | null | undefined
  label: string
}) {
  const { colors } = useAppTheme().theme
  const known = celsius != null && Number.isFinite(celsius)
  const current = known ? Math.min(MAX_CELSIUS, Math.max(0, celsius)) : 0
  const progress = current / MAX_CELSIUS
  const arcColor = {
    borderColor: colors.transparent,
    borderTopColor: colors.chartYield,
    borderRightColor: colors.chartYield,
  }
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{
        min: 0,
        max: MAX_CELSIUS,
        now: known ? current : undefined,
        text: known ? `${celsius} °C` : "—",
      }}
      style={styles.frame}
    >
      <View style={[styles.circle, { borderColor: colors.machineBorder }]} />
      {progress > 0 && (
        <View pointerEvents="none" style={[styles.half, styles.rightHalf]}>
          <View
            style={[
              styles.circle,
              styles.rightArc,
              arcColor,
              { transform: [{ rotate: `${45 - 180 + Math.min(progress, 0.5) * 360}deg` }] },
            ]}
          />
        </View>
      )}
      {progress > 0.5 && (
        <View pointerEvents="none" style={[styles.half, styles.leftHalf]}>
          <View
            style={[
              styles.circle,
              arcColor,
              { transform: [{ rotate: `${45 + (progress - 0.5) * 360}deg` }] },
            ]}
          />
        </View>
      )}
      <MaterialCommunityIcons name="thermometer" size={22} color={colors.chartYield} />
    </View>
  )
})

const styles = StyleSheet.create({
  circle: {
    borderRadius: SIZE / 2,
    borderWidth: 2,
    height: SIZE,
    left: 0,
    position: "absolute",
    top: 0,
    width: SIZE,
  },
  frame: { alignItems: "center", height: SIZE, justifyContent: "center", width: SIZE },
  half: { height: SIZE, overflow: "hidden", position: "absolute", top: 0, width: SIZE / 2 },
  leftHalf: { left: 0 },
  rightArc: { left: -SIZE / 2 },
  rightHalf: { left: SIZE / 2 },
})
