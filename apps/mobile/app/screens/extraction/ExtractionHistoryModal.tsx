import { useEffect, useState } from "react"
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native"
import { Feather } from "@expo/vector-icons"
import { useMMKVBoolean } from "react-native-mmkv"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { exampleExtraction } from "@/services/extraction/exampleExtraction"
import type { ExtractionRecord, ExtractionSummary } from "@/services/extraction/types"
import { useAppTheme } from "@/theme/context"
import { storage } from "@/utils/storage"

import { BrewingCurve } from "./BrewingCurve"
import { chartTime } from "./chartGeometry"
import { extractionLabels } from "./extractionLabels"
import type { DeviceSession } from "../../../modules/device-session/types"

const example = exampleExtraction()
export function ExtractionHistoryModal({
  session,
  revision,
  korean,
  onClose,
  extractionActive = false,
}: {
  session: DeviceSession | null
  revision?: string
  korean: boolean
  extractionActive?: boolean
  onClose(): void
}) {
  const { colors } = useAppTheme().theme
  const insets = useSafeAreaInsets()
  const common = korean ? extractionLabels.ko : extractionLabels.en
  const [history, setHistory] = useState<ExtractionSummary[]>([])
  const [selected, setSelected] = useState<ExtractionSummary>()
  const [record, setRecord] = useState<ExtractionRecord>()
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState<"delete" | "train">()
  const [mutationFailed, setMutationFailed] = useState(false)
  const [feedback, setFeedback] = useState<string>()
  const [hideExample, setHideExample] = useMMKVBoolean("espr.extraction.hideExample.v1", storage)
  const t = korean
    ? {
        title: "추출 기록",
        deleteRecord: "기록 삭제",
        deleteTitle: "추출 기록을 삭제할까요?",
        deleteBody:
          "삭제한 기록은 복구할 수 없습니다. 현재 모델은 유지되며, 재학습하면 남은 기록만 반영됩니다.",
        cancel: "취소",
        train: "모델 재학습",
        training: "학습 중…",
        mutationFailed: "작업을 완료하지 못했습니다. 다시 시도하세요.",
        updated: (shots: number, models: number) =>
          `모델 갱신 완료 · 기록 ${shots}개 · 모델 ${models}개`,
        close: "닫기",
        back: "기록 목록으로",
        example: "예시 기록",
        note: "실제 추출이 아닌 가짜 데이터이며 학습에 사용되지 않습니다.",
        loadFailed: "기록을 불러오지 못했습니다.",
        retry: "다시 시도",
        dose: "투입량",
        target: "목표",
        final: "최종 추출량",
        error: "목표 오차",
        time: "추출 시간",
        trained: "학습 반영",
        excluded: "학습 제외",
        complete: "완료",
        interrupted: "중단됨",
        progress: "진행 중",
      }
    : {
        title: "Extraction history",
        deleteRecord: "Delete record",
        deleteTitle: "Delete this extraction record?",
        deleteBody:
          "This cannot be undone. The current model is kept; retraining uses only the remaining records.",
        cancel: "Cancel",
        train: "Retrain model",
        training: "Training…",
        mutationFailed: "Unable to complete the operation. Please try again.",
        updated: (shots: number, models: number) =>
          `Model updated · ${shots} records · ${models} models`,
        close: "Close",
        back: "Back to history",
        example: "Example extraction",
        note: "Synthetic data, not a real extraction. Excluded from learning.",
        loadFailed: "Unable to load the record.",
        retry: "Retry",
        dose: "Dose",
        target: "Target",
        final: "Final yield",
        error: "Target error",
        time: "Duration",
        trained: "Used for learning",
        excluded: "Excluded from learning",
        complete: "Complete",
        interrupted: "Interrupted",
        progress: "In progress",
      }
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
      setFeedback(t.updated(result.trainedShots, result.modelCount))
      setRetry((value) => value + 1)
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
  const phase = (shot: ExtractionSummary) =>
    shot.phase === "completed" ? t.complete : shot.phase === "fault" ? t.interrupted : t.progress
  return (
    <Modal
      visible
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={() => {
        if (!busy) {
          if (selected) setSelected(undefined)
          else onClose()
        }
      }}
    >
      <View
        style={[styles.overlay, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12 }]}
      >
        <Pressable
          accessible={false}
          onPress={close}
          style={[styles.scrim, { backgroundColor: colors.palette.neutral900 }]}
        />
        <View
          accessibilityViewIsModal
          style={[styles.panel, { backgroundColor: colors.background }]}
        >
          <View style={styles.header}>
            {selected && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t.back}
                hitSlop={8}
                disabled={!!busy}
                onPress={() => setSelected(undefined)}
              >
                <Feather name="arrow-left" color={colors.text} size={22} />
              </Pressable>
            )}
            <Text
              text={selected?.isExample ? t.example : t.title}
              preset="subheading"
              style={styles.title}
            />
            {selected ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t.deleteRecord}
                disabled={!!busy || extractionActive || loading || !record}
                accessibilityState={{ disabled: !!busy || extractionActive || loading || !record }}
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
                  !session || busy || extractionActive || loading || failed
                    ? styles.disabled
                    : undefined,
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
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.close}
              disabled={!!busy}
              hitSlop={8}
              onPress={close}
            >
              <Feather name="x" size={22} color={colors.text} />
            </Pressable>
          </View>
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
          {loading && (
            <ActivityIndicator
              accessibilityLabel={korean ? "기록 불러오는 중" : "Loading history"}
              color={colors.tint}
            />
          )}
          {failed && (
            <View style={styles.failure}>
              <Text text={t.loadFailed} accessibilityRole="alert" />
              <Button text={t.retry} onPress={() => setRetry((n) => n + 1)} />
            </View>
          )}
          {selected ? (
            record && (
              <ScrollView contentContainerStyle={styles.content}>
                <View style={[styles.detailGroup, { borderColor: colors.border }]}>
                  <View style={styles.row}>
                    <Text
                      text={new Date(record.summary.startedAt).toLocaleString()}
                      size="xs"
                      style={{ color: colors.textDim }}
                    />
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
                      value={chartTime(record.summary.durationMs)}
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
                  {record.summary.reason && (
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
                />
                <View style={[styles.detailGroup, { borderColor: colors.border }]}>
                  <Text
                    text={korean ? "추출 설정" : "Extraction settings"}
                    preset="bold"
                    size="sm"
                  />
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
                    <View style={[styles.metrics, styles.divider, { borderColor: colors.border }]}>
                      <DetailMetric
                        label={korean ? "측정 온도" : "Measured temperature"}
                        value={`${machine.temperatureC ?? "—"} °C`}
                      />
                      <DetailMetric
                        label={korean ? "목표 온도" : "Target temperature"}
                        value={`${machine.targetTemperatureC ?? "—"} °C`}
                      />
                    </View>
                  )}
                  {record.summary.source?.temperatureC != null && (
                    <DetailMetric
                      label={korean ? "기록 온도" : "Recorded temperature"}
                      value={`${record.summary.source.temperatureC} °C`}
                    />
                  )}
                  {(machine?.pressureSetting != null || record.summary.mode != null) && (
                    <View style={[styles.metrics, styles.divider, { borderColor: colors.border }]}>
                      {machine?.pressureSetting != null && (
                        <DetailMetric
                          label={korean ? "압력 설정" : "Pressure setting"}
                          value={String(machine.pressureSetting)}
                        />
                      )}
                      {record.summary.mode != null && (
                        <DetailMetric
                          label={korean ? "추출 모드" : "Extraction mode"}
                          value={
                            record.summary.mode === "hotExtraction" ? common.heated : common.brew
                          }
                        />
                      )}
                    </View>
                  )}
                </View>
                <View style={[styles.detailGroup, { borderColor: colors.border }]}>
                  <View style={styles.row}>
                    <Text
                      text={korean ? "기록 정보" : "Record information"}
                      preset="bold"
                      size="sm"
                    />
                    <Text
                      text={
                        record.summary.learningApplied && !record.summary.isExample
                          ? t.trained
                          : t.excluded
                      }
                      size="xs"
                      style={{ color: colors.textDim }}
                    />
                  </View>
                  <Text
                    text={`${record.samples.length} ${korean ? "개 샘플" : "samples"}`}
                    size="xs"
                    style={{ color: colors.textDim }}
                  />
                  {record.summary.isExample && (
                    <Text text={t.note} size="xs" style={{ color: colors.textDim }} />
                  )}
                  {record.summary.source && (
                    <>
                      <Text
                        text={`${record.summary.source.app} · #${record.summary.source.recordId}`}
                        size="sm"
                      />
                      <Text
                        text={
                          korean
                            ? "가져온 실제 기록입니다. 정지 시점 정보가 없어 학습에서 제외됩니다."
                            : "Imported recording. Excluded from learning because the stop-command time is unknown."
                        }
                        size="xs"
                        style={{ color: colors.textDim }}
                      />
                    </>
                  )}
                  {record.summary.learningExclusionReason && (
                    <Text
                      text={
                        record.summary.learningExclusionReason === "weightJump"
                          ? korean
                            ? "급격한 무게 변화가 감지되어 학습에서 제외되었습니다."
                            : "Excluded from learning after a sudden weight change."
                          : korean
                            ? "과유량이 감지되어 학습에서 제외되었습니다."
                            : "Excluded from learning after excessive flow."
                      }
                      size="xs"
                      style={{ color: colors.textDim }}
                    />
                  )}
                </View>
              </ScrollView>
            )
          ) : (
            <FlatList
              data={history}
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
                  style={[styles.item, { borderColor: colors.border }]}
                >
                  <View style={styles.row}>
                    <Text
                      text={
                        item.isExample
                          ? t.example
                          : item.source
                            ? `${item.source.app} · #${item.source.recordId}`
                            : new Date(item.startedAt).toLocaleString()
                      }
                      preset="bold"
                    />
                    <Feather name="chevron-right" size={18} color={colors.textDim} />
                  </View>
                  <Text
                    text={`${t.dose} ${item.doseGrams?.toFixed(1) ?? "—"} g · ${t.target} ${item.targetGrams?.toFixed(1) ?? "—"} g · ${t.final} ${(item.finalGrams ?? item.weightGrams).toFixed(1)} g`}
                    size="xs"
                  />
                  <Text
                    text={`${phase(item)} · ${item.isExample ? t.excluded : item.learningApplied ? t.trained : t.excluded}`}
                    size="xs"
                    style={{ color: colors.textDim }}
                  />
                </Pressable>
              )}
            />
          )}
        </View>
      </View>
    </Modal>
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
      <Text text={label} size="xs" style={{ color: colors.textDim }} />
      <Text text={value} preset={prominent ? "heading" : "bold"} size={prominent ? "xl" : "sm"} />
    </View>
  )
}
const styles = StyleSheet.create({
  badge: { borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 },
  content: { gap: 12, padding: 16, paddingBottom: 24 },
  detailGroup: { borderRadius: 14, borderWidth: 1, gap: 14, padding: 16 },
  disabled: { opacity: 0.4 },
  divider: { borderTopWidth: 1, paddingTop: 14 },
  failure: { gap: 8, padding: 16 },
  header: { alignItems: "center", flexDirection: "row", gap: 12, padding: 16 },
  item: { borderRadius: 14, borderWidth: 1, gap: 8, padding: 14 },
  metric: { flex: 1, gap: 4 },
  metrics: { flexDirection: "row", gap: 16 },
  notice: { paddingBottom: 12, paddingHorizontal: 16 },
  overlay: { flex: 1, justifyContent: "flex-end", paddingHorizontal: 12 },
  panel: { borderRadius: 20, height: "90%", overflow: "hidden" },
  row: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
  scrim: { ...StyleSheet.absoluteFillObject, opacity: 0.5 },
  title: { flex: 1 },
  trainingButton: { alignItems: "center", flexDirection: "row", gap: 6 },
})
