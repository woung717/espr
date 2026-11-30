import { useEffect, useRef, useState } from "react"
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  View,
} from "react-native"
import { Feather } from "@expo/vector-icons"
import { useMMKVBoolean } from "react-native-mmkv"

import { AppSheet } from "@/components/AppSheet"
import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { translationsFor } from "@/i18n"
import type { ExtractionHistorySession } from "@/services/devices/types"
import { exampleExtraction } from "@/services/extraction/exampleExtraction"
import { extractionTimeline } from "@/services/extraction/extractionTimeline"
import type { ExtractionRecord, ExtractionSummary } from "@/services/extraction/types"
import { useAppTheme } from "@/theme/context"
import { storage } from "@/utils/storage"

import { BrewingCurve } from "./BrewingCurve"
import { chartTime } from "./chartGeometry"

const example = exampleExtraction()
const normalCompleted = (shot: ExtractionSummary) =>
  shot.phase === "completed" &&
  shot.reason === "target" &&
  shot.stopConfirmed === true &&
  !shot.source &&
  !shot.learningExclusionReason
const defaultsToInclusion = (shot: ExtractionSummary) =>
  !shot.manuallySaved && !shot.isExample && normalCompleted(shot) && shot.learningApplied === true
const inclusionEnabled = (shot: ExtractionSummary) =>
  !shot.isExample &&
  !shot.source &&
  (shot.includeInRetraining === true ||
    (shot.includeInRetraining !== false && defaultsToInclusion(shot)))
const showInclusionToggle = (shot: ExtractionSummary) =>
  !shot.isExample &&
  !shot.source &&
  (shot.manuallySaved === true || shot.includeInRetraining === true || defaultsToInclusion(shot))
export function ExtractionHistoryModal({
  session,
  revision,
  korean,
  onClose,
  extractionActive = false,
}: {
  session: ExtractionHistorySession | null
  revision?: string
  korean: boolean
  extractionActive?: boolean
  onClose(): void
}) {
  const { colors } = useAppTheme().theme
  const translations = translationsFor(korean ? "ko" : "en")
  const common = translations.extraction
  const [history, setHistory] = useState<ExtractionSummary[]>([])
  const [selected, setSelected] = useState<ExtractionSummary>()
  const [record, setRecord] = useState<ExtractionRecord>()
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState<"delete" | "train" | "inclusion">()
  const [mutationFailed, setMutationFailed] = useState(false)
  const [feedback, setFeedback] = useState<string>()
  const [toast, setToast] = useState<string>()
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current)
    },
    [],
  )
  const [hideExample, setHideExample] = useMMKVBoolean("espr.extraction.hideExample.v1", storage)
  const t = translations.extractionHistory
  useEffect(() => {
    let mounted = true
    setLoading(true)
    setFailed(false)
    setRecord(undefined)
    const load = async () => {
      if (selected) {
        const result = selected.isExample
          ? example
          : await session?.getExtractionRecord(selected.id)
        if (mounted) {
          setRecord(result)
          setFailed(!result)
        }
      } else {
        const records = (await session?.getExtractionHistory()) ?? []
        if (mounted)
          setHistory([
            ...records.filter((shot) => shot.id !== example.summary.id),
            ...(hideExample ? [] : [example.summary]),
          ])
      }
    }
    void load()
      .catch(() => {
        if (mounted) {
          setFailed(true)
          if (!selected) setHistory(hideExample ? [] : [example.summary])
        }
      })
      .finally(() => {
        if (mounted) setLoading(false)
      })
    return () => {
      mounted = false
    }
  }, [session, selected, retry, revision, hideExample])
  const remove = async () => {
    if (!selected || busy || extractionActive) return
    setBusy("delete")
    setMutationFailed(false)
    setFeedback(undefined)
    try {
      if (selected.isExample) setHideExample(true)
      else {
        if (!session) throw new Error("unavailable")
        await session.deleteExtractionRecord(selected.id)
      }
      setHistory((current) => current.filter((shot) => shot.id !== selected.id))
      setSelected(undefined)
      setRecord(undefined)
    } catch {
      setMutationFailed(true)
    } finally {
      setBusy(undefined)
    }
  }
  const retrain = async () => {
    if (!session || busy || extractionActive) return
    setBusy("train")
    setMutationFailed(false)
    setFeedback(undefined)
    try {
      const result = await session.retrainExtractionModels()
      setFeedback(t.updated.replace("{{shots}}", String(result.trainedShots)))
      setRetry((value) => value + 1)
    } catch {
      setMutationFailed(true)
    } finally {
      setBusy(undefined)
    }
  }
  const setLearningInclusion = async (included: boolean) => {
    if (!session || !record || busy || extractionActive) return
    setBusy("inclusion")
    setMutationFailed(false)
    try {
      const updated = await session.setExtractionLearningInclusion(record.summary.id, included)
      setRecord(updated)
      setHistory((current) =>
        current.map((shot) => (shot.id === updated.summary.id ? updated.summary : shot)),
      )
      setToast(included ? t.inclusionEnabled : t.inclusionDisabled)
      if (toastTimer.current) clearTimeout(toastTimer.current)
      toastTimer.current = setTimeout(() => setToast(undefined), 2500)
    } catch {
      setMutationFailed(true)
    } finally {
      setBusy(undefined)
    }
  }
  const close = () => {
    if (!busy) onClose()
  }
  const machine = record?.summary.decisionMachineContext ?? record?.summary.machineContext
  const timeline = record ? extractionTimeline(record.summary) : undefined
  const learned =
    !!record?.summary.learningApplied &&
    !record.summary.isExample &&
    !record.summary.learningExclusionReason &&
    record.summary.includeInRetraining !== false
  const included = !!record && !learned && inclusionEnabled(record.summary)
  const phase = (shot: ExtractionSummary) =>
    shot.phase === "completed" ? t.complete : shot.phase === "fault" ? t.interrupted : t.progress
  const trainingLabel = (shot: ExtractionSummary) =>
    shot.isExample || shot.source
      ? t.excluded
      : shot.includeInRetraining === false
        ? t.excluded
        : shot.learningApplied
          ? t.trained
          : inclusionEnabled(shot)
            ? t.included
            : t.excluded
  const shotTitle = (shot: ExtractionSummary) =>
    shot.isExample
      ? t.example
      : shot.source
        ? `${shot.source.app} · #${shot.source.recordId}`
        : new Date(shot.startedAt).toLocaleString()
  const headerLeading = selected ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t.back}
      hitSlop={8}
      disabled={!!busy}
      onPress={() => setSelected(undefined)}
    >
      <Feather name="arrow-left" color={colors.text} size={22} />
    </Pressable>
  ) : undefined
  const headerActions = selected ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t.deleteRecord}
      disabled={!!busy || extractionActive || loading || !record}
      accessibilityState={{
        disabled: !!busy || extractionActive || loading || !record,
      }}
      hitSlop={8}
      style={busy || extractionActive || loading || !record ? styles.disabled : undefined}
      onPress={() =>
        Alert.alert(t.deleteTitle, t.deleteBody, [
          { text: t.cancel, style: "cancel" },
          {
            text: t.deleteRecord,
            style: "destructive",
            onPress: () => {
              void remove()
            },
          },
        ])
      }
    >
      {busy === "delete" ? (
        <ActivityIndicator color={colors.tint} />
      ) : (
        <Feather name="trash-2" size={21} color={colors.error} />
      )}
    </Pressable>
  ) : (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t.train}
      disabled={!session || !!busy || extractionActive || loading || failed}
      accessibilityState={{
        disabled: !session || !!busy || extractionActive || loading || failed,
      }}
      onPress={() => {
        void retrain()
      }}
      style={[
        styles.trainingButton,
        !session || busy || extractionActive || loading || failed ? styles.disabled : undefined,
      ]}
    >
      {busy === "train" ? (
        <ActivityIndicator size="small" color={colors.tint} />
      ) : (
        <Feather name="refresh-cw" size={18} color={colors.tint} />
      )}
      <Text
        text={busy === "train" ? t.training : t.train}
        size="xs"
        style={{ color: colors.tint }}
      />
    </Pressable>
  )
  return (
    <AppSheet
      title={selected?.isExample ? t.example : t.title}
      toast={toast}
      onClose={close}
      disabled={!!busy}
      scroll={false}
      panelStyle={styles.panel}
      headerLeading={headerLeading}
      headerActions={headerActions}
    >
      {feedback && (
        <Text
          text={feedback}
          accessibilityRole="alert"
          style={[styles.notice, { color: colors.tint }]}
        />
      )}
      {mutationFailed && (
        <Text
          text={t.mutationFailed}
          accessibilityRole="alert"
          style={[styles.notice, { color: colors.error }]}
        />
      )}
      {loading && <ActivityIndicator accessibilityLabel={t.loading} color={colors.tint} />}
      {failed && (
        <View style={styles.failure}>
          <Text text={t.loadFailed} accessibilityRole="alert" />
          <Button text={t.retry} onPress={() => setRetry((n) => n + 1)} />
        </View>
      )}
      {selected ? (
        record && (
          <ScrollView style={styles.fill} contentContainerStyle={styles.content}>
            <View
              style={[
                styles.detailGroup,
                { borderColor: colors.border, backgroundColor: colors.surface },
              ]}
            >
              <View style={styles.row}>
                <View style={styles.timestamp}>
                  <Text
                    text={new Date(record.summary.startedAt).toLocaleString()}
                    preset="bold"
                    size="xs"
                    style={[styles.timestampText, { color: colors.textDim }]}
                  />
                  <View
                    accessible
                    accessibilityRole="image"
                    accessibilityLabel={learned ? t.trained : included ? t.included : t.excluded}
                  >
                    <Feather
                      name={learned ? "check-circle" : included ? "clock" : "minus-circle"}
                      size={14}
                      color={learned ? colors.tint : colors.textDim}
                    />
                  </View>
                </View>
                <View style={[styles.badge, { backgroundColor: colors.tintInactive }]}>
                  <Text
                    text={phase(record.summary)}
                    size="xs"
                    preset="bold"
                    style={{
                      color: record.summary.phase === "fault" ? colors.error : colors.text,
                    }}
                  />
                </View>
              </View>
              <View style={styles.metrics}>
                <DetailMetric
                  label={t.final}
                  value={`${(record.summary.finalGrams ?? record.summary.weightGrams).toFixed(1)} g`}
                  prominent
                />
                <DetailMetric
                  label={t.time}
                  value={chartTime(timeline?.durationMs ?? 0)}
                  prominent
                />
              </View>
              {record.summary.errorGrams != null && (
                <Text
                  text={`${t.error} ${record.summary.errorGrams >= 0 ? "+" : ""}${record.summary.errorGrams.toFixed(1)} g`}
                  size="xs"
                  style={{ color: colors.textDim }}
                />
              )}
              {showInclusionToggle(record.summary) && (
                <View style={styles.row}>
                  <Text text={t.includeInRetraining} size="sm" />
                  <Switch
                    accessibilityLabel={t.includeInRetraining}
                    value={inclusionEnabled(record.summary)}
                    disabled={!session || !!busy || extractionActive}
                    onValueChange={(included) => {
                      void setLearningInclusion(included)
                    }}
                    thumbColor={colors.onTint}
                    trackColor={{ false: colors.palette.neutral400, true: colors.tint }}
                    ios_backgroundColor={colors.palette.neutral400}
                  />
                </View>
              )}
              {record.summary.reason && record.summary.reason !== "target" && (
                <Text
                  text={common.reasons[record.summary.reason]}
                  size="xs"
                  style={{
                    color: record.summary.phase === "fault" ? colors.error : colors.textDim,
                  }}
                />
              )}
            </View>
            <BrewingCurve
              samples={record.samples}
              stopElapsedMs={record.summary.stopElapsedMs}
              timeOriginMs={timeline?.originMs}
              korean={korean}
            />
            <View
              style={[
                styles.detailGroup,
                { borderColor: colors.border, backgroundColor: colors.surface },
              ]}
            >
              <Text text={t.settings} preset="bold" size="sm" />
              <View style={styles.metrics}>
                <DetailMetric
                  label={t.dose}
                  value={`${record.summary.doseGrams?.toFixed(1) ?? "—"} g`}
                />
                <DetailMetric
                  label={t.target}
                  value={`${record.summary.targetGrams?.toFixed(1) ?? "—"} g`}
                />
              </View>
              {(machine?.temperatureC != null || machine?.targetTemperatureC != null) && (
                <View
                  style={[
                    styles.metrics,
                    styles.divider,
                    { borderColor: colors.border, backgroundColor: colors.surface },
                  ]}
                >
                  <DetailMetric
                    label={t.measuredTemperature}
                    value={`${machine.temperatureC ?? "—"} °C`}
                  />
                  <DetailMetric
                    label={t.targetTemperature}
                    value={`${machine.targetTemperatureC ?? "—"} °C`}
                  />
                </View>
              )}
              {record.summary.source?.temperatureC != null && (
                <DetailMetric
                  label={t.recordedTemperature}
                  value={`${record.summary.source.temperatureC} °C`}
                />
              )}
              {(machine?.pressureSetting != null || record.summary.mode != null) && (
                <View
                  style={[
                    styles.metrics,
                    styles.divider,
                    { borderColor: colors.border, backgroundColor: colors.surface },
                  ]}
                >
                  {machine?.pressureSetting != null && (
                    <DetailMetric
                      label={t.pressureSetting}
                      value={String(machine.pressureSetting)}
                    />
                  )}
                  {record.summary.mode != null && (
                    <DetailMetric
                      label={t.extractionMode}
                      value={record.summary.mode === "hotExtraction" ? common.heated : common.brew}
                    />
                  )}
                </View>
              )}
            </View>
          </ScrollView>
        )
      ) : (
        <FlatList
          data={history}
          style={styles.fill}
          ListEmptyComponent={!loading && !failed ? <Text text={common.empty} /> : null}
          keyExtractor={(shot) => shot.id}
          contentContainerStyle={styles.content}
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                item.isExample
                  ? t.example
                  : item.source
                    ? `${item.source.app} · #${item.source.recordId}`
                    : `${new Date(item.startedAt).toLocaleString()} · ${item.targetGrams?.toFixed(1) ?? "—"} g`
              }
              onPress={() => setSelected(item)}
              style={[styles.item, { borderColor: colors.border, backgroundColor: colors.surface }]}
            >
              <View style={styles.row}>
                <Text text={shotTitle(item)} preset="bold" />
                <Feather name="chevron-right" size={18} color={colors.textDim} />
              </View>
              <Text
                text={`${t.dose} ${item.doseGrams?.toFixed(1) ?? "—"} g · ${t.target} ${item.targetGrams?.toFixed(1) ?? "—"} g · ${t.final} ${(item.finalGrams ?? item.weightGrams).toFixed(1)} g`}
                size="xs"
              />
              <Text
                text={`${phase(item)} · ${trainingLabel(item)}`}
                size="xs"
                style={{ color: colors.textDim }}
              />
            </Pressable>
          )}
        />
      )}
    </AppSheet>
  )
}
function DetailMetric({
  label,
  value,
  prominent = false,
}: {
  label: string
  value: string
  prominent?: boolean
}) {
  const { colors } = useAppTheme().theme
  return (
    <View accessible accessibilityLabel={`${label} ${value}`} style={styles.metric}>
      <Text text={label} preset="bold" size="xs" style={{ color: colors.textDim }} />
      <Text text={value} preset={prominent ? "heading" : "bold"} size={prominent ? "xl" : "sm"} />
    </View>
  )
}
const styles = StyleSheet.create({
  badge: { borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 },
  content: { gap: 12, paddingBottom: 32 },
  detailGroup: { borderRadius: 20, borderWidth: 1, gap: 14, padding: 16 },
  disabled: { opacity: 0.4 },
  divider: { borderTopWidth: 1, paddingTop: 14 },
  failure: { gap: 8 },
  fill: { flex: 1 },
  item: { borderRadius: 20, borderWidth: 1, gap: 8, padding: 14 },
  metric: { flex: 1, gap: 4 },
  metrics: { flexDirection: "row", gap: 16 },
  notice: { paddingBottom: 12 },
  panel: { height: "90%" },
  row: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
  timestamp: { alignItems: "center", flex: 1, flexDirection: "row", gap: 6 },
  timestampText: { flexShrink: 1 },
  trainingButton: { alignItems: "center", flexDirection: "row", gap: 6 },
})
