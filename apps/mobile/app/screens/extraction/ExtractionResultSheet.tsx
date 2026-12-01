import { Pressable, StyleSheet, View } from "react-native"
import { MaterialCommunityIcons } from "@expo/vector-icons"

import { AppSheet } from "@/components/AppSheet"
import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { translationsFor } from "@/i18n"
import type { AutomaticExtractionSession } from "@/services/devices/types"
import type {
  ExtractionRecord,
  ExtractionSample,
  ExtractionSummary,
} from "@/services/extraction/types"
import { useAppTheme } from "@/theme/context"

import { BrewingCurve } from "./BrewingCurve"
import { chartTime } from "./chartGeometry"

/** Live progress or final result for one automatic extraction. */
export function ExtractionResultSheet({
  shot,
  timeline,
  samples,
  record,
  active,
  korean,
  session,
  error,
  requesting,
  savedFailedId,
  resultFlow,
  onStop,
  onDismiss,
  onSaveFailed,
}: {
  shot: ExtractionSummary
  timeline?: { originMs: number | null; durationMs: number }
  samples: ExtractionSample[]
  record?: ExtractionRecord
  active: boolean
  korean: boolean
  session: AutomaticExtractionSession | null
  error?: string
  requesting: boolean
  savedFailedId?: string
  resultFlow?: number | null
  onStop: () => void
  onDismiss: () => void
  onSaveFailed: () => void
}) {
  const { colors } = useAppTheme().theme
  const t = translationsFor(korean ? "ko" : "en").extraction
  const currentRecord = record?.summary.id === shot.id ? record : undefined
  const resultYield = shot.finalGrams ?? shot.weightGrams
  const resultProgress =
    shot.targetGrams && shot.targetGrams > 0
      ? Math.min(1, Math.max(0, resultYield / shot.targetGrams))
      : 0
  const resultActionDisabled = requesting || shot.phase === "stopping" || shot.phase === "settling"
  const latestSampleContext = samples[samples.length - 1]?.machineContext
  const measuredTemperatureC =
    latestSampleContext?.temperatureC ??
    shot.machineContext?.temperatureC ??
    shot.decisionMachineContext?.temperatureC
  const targetTemperatureC =
    shot.machineContext?.targetTemperatureC ?? latestSampleContext?.targetTemperatureC
  const temperatureText = (value?: number) => (value == null ? "—" : `${value} °C`)
  const heatedExtraction = shot.mode === "hotExtraction"
  const preExtraction =
    heatedExtraction &&
    (shot.phase === "measuring" ||
      shot.phase === "preparing" ||
      shot.phase === "starting" ||
      shot.phase === "heating")
  const showTemperature =
    heatedExtraction && (measuredTemperatureC != null || targetTemperatureC != null)
  return (
    <AppSheet
      title={active ? t.progress : t.result}
      onClose={() => {
        if (!active) onDismiss()
      }}
      disabled={active}
      panelStyle={styles.resultSheet}
      error={error}
    >
      <View style={styles.result}>
        <View style={styles.resultHeader}>
          <View style={styles.resultStatus}>
            <View style={styles.resultTitle}>
              <Text
                text={
                  shot.phase === "extracting" && timeline?.originMs === null
                    ? t.waitingForExtraction
                    : t.phases[shot.phase]
                }
                preset="bold"
              />
              {!active && (
                <View
                  accessible
                  accessibilityRole="image"
                  accessibilityLabel={shot.learningApplied ? t.trained : t.excluded}
                >
                  <MaterialCommunityIcons
                    name={shot.learningApplied ? "school" : "school-outline"}
                    size={15}
                    color={shot.learningApplied ? colors.tint : colors.textDim}
                  />
                </View>
              )}
            </View>
            <Text
              text={chartTime(timeline?.durationMs ?? 0)}
              size="xs"
              style={{ color: colors.textDim }}
            />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={active ? t.stop : t.back}
            accessibilityState={{ disabled: resultActionDisabled }}
            disabled={resultActionDisabled}
            onPress={active ? onStop : onDismiss}
            style={[
              styles.resultAction,
              {
                backgroundColor: active ? colors.errorBackground : colors.surface,
                borderColor: active ? colors.error : colors.border,
              },
            ]}
          >
            <MaterialCommunityIcons
              name={active ? "stop-circle-outline" : "keyboard-return"}
              size={16}
              color={resultActionDisabled ? colors.textDim : active ? colors.error : colors.text}
            />
            <Text
              text={active ? t.stop : t.back}
              size="xs"
              weight="semiBold"
              style={{
                color: resultActionDisabled ? colors.textDim : active ? colors.error : colors.text,
              }}
            />
          </Pressable>
        </View>
        {preExtraction ? (
          <View
            style={[
              styles.liveMetrics,
              { borderTopColor: colors.border, borderBottomColor: colors.border },
            ]}
          >
            <View style={styles.liveMetric}>
              <Text text={t.temperature} size="xxs" style={{ color: colors.textDim }} />
              <Text
                testID="automatic-temperature"
                text={temperatureText(measuredTemperatureC)}
                weight="semiBold"
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.7}
                style={styles.liveValue}
              />
            </View>
            <View style={[styles.liveDivider, { backgroundColor: colors.border }]} />
            <View style={styles.liveMetric}>
              <Text text={t.targetTemperature} size="xxs" style={{ color: colors.textDim }} />
              <Text
                testID="automatic-target-temperature"
                text={temperatureText(targetTemperatureC)}
                weight="semiBold"
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.7}
                style={styles.liveValue}
              />
            </View>
          </View>
        ) : (
          <View style={styles.metricGroup}>
            {showTemperature && (
              <View style={styles.compactTemperatures}>
                <View style={styles.compactMetric}>
                  <Text text={t.temperature} size="xxs" style={{ color: colors.textDim }} />
                  <Text
                    testID="automatic-temperature"
                    text={temperatureText(measuredTemperatureC)}
                    weight="semiBold"
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.7}
                    style={styles.compactValue}
                  />
                </View>
                <View style={[styles.liveDivider, { backgroundColor: colors.border }]} />
                <View style={styles.compactMetric}>
                  <Text text={t.targetTemperature} size="xxs" style={{ color: colors.textDim }} />
                  <Text
                    testID="automatic-target-temperature"
                    text={temperatureText(targetTemperatureC)}
                    weight="semiBold"
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.7}
                    style={styles.compactValue}
                  />
                </View>
              </View>
            )}
            <View
              style={[
                styles.liveMetrics,
                { borderTopColor: colors.border, borderBottomColor: colors.border },
              ]}
            >
              <View style={styles.liveMetric}>
                <Text text={t.current} size="xxs" style={{ color: colors.textDim }} />
                <Text
                  testID="automatic-yield"
                  text={`${resultYield.toFixed(1)} g`}
                  weight="semiBold"
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.7}
                  style={styles.liveValue}
                />
              </View>
              <View style={[styles.liveDivider, { backgroundColor: colors.border }]} />
              <View style={styles.liveMetric}>
                <Text text={t.time} size="xxs" style={{ color: colors.textDim }} />
                <Text
                  text={chartTime(timeline?.durationMs ?? 0)}
                  weight="semiBold"
                  numberOfLines={1}
                  style={styles.liveValue}
                />
              </View>
              <View style={[styles.liveDivider, { backgroundColor: colors.border }]} />
              <View style={styles.liveMetric}>
                <Text text={t.flow} size="xxs" style={{ color: colors.textDim }} />
                <Text
                  testID="automatic-flow"
                  text={`${resultFlow?.toFixed(1) ?? "—"} g/s`}
                  weight="semiBold"
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.7}
                  style={styles.liveValue}
                />
              </View>
            </View>
          </View>
        )}
        <View style={[styles.progressTrack, { backgroundColor: colors.border }]}>
          <View
            style={[
              styles.progressFill,
              { backgroundColor: colors.tint, width: `${resultProgress * 100}%` },
            ]}
          />
        </View>
        {(shot.reason === "stopUnconfirmed" || (!active && shot.reason)) && (
          <View style={[styles.details, { borderTopColor: colors.border }]}>
            {active && shot.reason === "stopUnconfirmed" && (
              <Text text={t.stopUnconfirmedPending} style={{ color: colors.textDim }} />
            )}
            {!active && shot.reason && (
              <Text
                text={t.reasons[shot.reason]}
                style={{ color: shot.phase === "fault" ? colors.error : colors.textDim }}
              />
            )}
          </View>
        )}
        <View style={[styles.resultSummary, { borderTopColor: colors.border }]}>
          {!active && shot.errorGrams != null && (
            <View style={styles.liveMetric}>
              <Text text={t.delta} size="xxs" style={{ color: colors.textDim }} />
              <Text
                text={`${shot.errorGrams >= 0 ? "+" : ""}${shot.errorGrams.toFixed(1)} g`}
                size="xs"
                weight="semiBold"
              />
            </View>
          )}
          <View style={styles.liveMetric}>
            <Text text={t.doseTarget} size="xxs" style={{ color: colors.textDim }} />
            <Text
              text={`${shot.doseGrams?.toFixed(1) ?? "—"} / ${shot.targetGrams?.toFixed(1) ?? "—"} g`}
              size="xs"
              weight="semiBold"
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
            />
          </View>
          <View style={styles.liveMetric}>
            <Text text={t.predictionShort} size="xxs" style={{ color: colors.textDim }} />
            <Text
              text={`${shot.predictedFinalGrams?.toFixed(1) ?? "—"} g`}
              size="xs"
              weight="semiBold"
            />
          </View>
        </View>
        {shot.phase === "fault" && samples.length ? (
          <Button
            text={
              savedFailedId === shot.id || currentRecord?.summary.manuallySaved
                ? t.saved
                : t.saveFailed
            }
            disabled={
              requesting ||
              !session ||
              savedFailedId === shot.id ||
              currentRecord?.summary.manuallySaved
            }
            onPress={onSaveFailed}
          />
        ) : null}
        <BrewingCurve
          samples={samples}
          korean={korean}
          stopElapsedMs={shot.stopElapsedMs}
          timeOriginMs={timeline?.originMs}
        />
        {active && (
          <Text
            text={t.foreground}
            size="xxs"
            style={[styles.centered, { color: colors.textDim }]}
          />
        )}
      </View>
    </AppSheet>
  )
}

const styles = StyleSheet.create({
  centered: { textAlign: "center" },
  compactMetric: { alignItems: "center", flex: 1, minWidth: 0 },
  compactTemperatures: { flexDirection: "row", gap: 8 },
  compactValue: { fontSize: 14, letterSpacing: -0.2, lineHeight: 16 },
  details: { borderTopWidth: StyleSheet.hairlineWidth, gap: 6, paddingTop: 12 },
  liveDivider: { alignSelf: "stretch", width: StyleSheet.hairlineWidth },
  liveMetric: { alignItems: "center", flex: 1, gap: 2, minWidth: 0 },
  liveMetrics: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    paddingVertical: 10,
  },
  liveValue: { fontSize: 24, letterSpacing: -0.8, lineHeight: 30 },
  metricGroup: { gap: 6 },
  progressFill: { borderRadius: 2, height: "100%" },
  progressTrack: { borderRadius: 2, height: 4, overflow: "hidden" },
  result: { gap: 14 },
  resultAction: {
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 10,
  },
  resultHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
  },
  resultSheet: { height: "92%", maxHeight: "92%" },
  resultStatus: { flex: 1, gap: 2 },
  resultSummary: {
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 8,
    paddingTop: 10,
  },
  resultTitle: { alignItems: "center", flexDirection: "row", gap: 6 },
})
