import { useEffect, useState } from "react"
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native"
import { Feather } from "@expo/vector-icons"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { exampleExtraction } from "@/services/extraction/exampleExtraction"
import type { ExtractionRecord, ExtractionSummary } from "@/services/extraction/types"
import { useAppTheme } from "@/theme/context"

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
}: {
  session: DeviceSession | null
  revision?: string
  korean: boolean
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
  const t = korean
    ? {
        title: "추출 기록",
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
          setHistory([...records.filter((shot) => shot.id !== example.summary.id), example.summary])
      }
    }
    void load()
      .catch(() => {
        if (mounted) {
          setFailed(true)
          if (!selected) setHistory([example.summary])
        }
      })
      .finally(() => {
        if (mounted) setLoading(false)
      })
    return () => {
      mounted = false
    }
  }, [session, selected, retry, revision])
  const machine = record?.summary.decisionMachineContext ?? record?.summary.machineContext
  const phase = (shot: ExtractionSummary) =>
    shot.phase === "completed" ? t.complete : shot.phase === "fault" ? t.interrupted : t.progress
  return (
    <Modal
      visible
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={() => (selected ? setSelected(undefined) : onClose())}
    >
      <View
        style={[styles.overlay, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12 }]}
      >
        <Pressable
          accessible={false}
          onPress={onClose}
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
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.close}
              hitSlop={8}
              onPress={onClose}
            >
              <Feather name="x" size={22} color={colors.text} />
            </Pressable>
          </View>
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
                {record.summary.isExample && (
                  <Text text={t.note} style={{ color: colors.textDim }} />
                )}
                <Text text={new Date(record.summary.startedAt).toLocaleString()} size="xs" />
                <Text text={phase(record.summary)} preset="bold" />
                {record.summary.reason && <Text text={common.reasons[record.summary.reason]} />}
                <Text
                  text={`${t.dose} ${record.summary.doseGrams.toFixed(1)} g · ${t.target} ${record.summary.targetGrams.toFixed(1)} g`}
                />
                <Text
                  text={`${t.final} ${(record.summary.finalGrams ?? record.summary.weightGrams).toFixed(1)} g`}
                  preset="subheading"
                />
                <Text text={`${t.time} ${chartTime(record.summary.durationMs)}`} />
                {record.summary.errorGrams != null && (
                  <Text
                    text={`${t.error} ${record.summary.errorGrams >= 0 ? "+" : ""}${record.summary.errorGrams.toFixed(1)} g`}
                  />
                )}
                <Text
                  text={
                    record.summary.learningApplied && !record.summary.isExample
                      ? t.trained
                      : t.excluded
                  }
                  size="xs"
                />
                {machine?.targetTemperatureC != null && (
                  <Text
                    text={`${korean ? "목표 온도" : "Target temperature"} ${machine.targetTemperatureC} °C`}
                  />
                )}
                {machine?.temperatureC != null && (
                  <Text
                    text={`${korean ? "측정 온도" : "Measured temperature"} ${machine.temperatureC} °C`}
                  />
                )}
                {machine?.pressureSetting != null && (
                  <Text
                    text={`${korean ? "압력 설정 (기기 코드)" : "Pressure setting (device code)"} ${machine.pressureSetting}`}
                  />
                )}
                <BrewingCurve
                  samples={record.samples}
                  stopElapsedMs={record.summary.stopElapsedMs}
                />
              </ScrollView>
            )
          ) : (
            <FlatList
              data={history}
              keyExtractor={(shot) => shot.id}
              contentContainerStyle={styles.content}
              renderItem={({ item }) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    item.isExample
                      ? t.example
                      : `${new Date(item.startedAt).toLocaleString()} · ${item.targetGrams.toFixed(1)} g`
                  }
                  onPress={() => setSelected(item)}
                  style={[styles.item, { borderColor: colors.border }]}
                >
                  <View style={styles.row}>
                    <Text
                      text={item.isExample ? t.example : new Date(item.startedAt).toLocaleString()}
                      preset="bold"
                    />
                    <Feather name="chevron-right" size={18} color={colors.textDim} />
                  </View>
                  <Text
                    text={`${t.dose} ${item.doseGrams.toFixed(1)} g · ${t.target} ${item.targetGrams.toFixed(1)} g · ${t.final} ${(item.finalGrams ?? item.weightGrams).toFixed(1)} g`}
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
const styles = StyleSheet.create({
  content: { gap: 12, padding: 16, paddingBottom: 24 },
  failure: { gap: 8, padding: 16 },
  header: { alignItems: "center", flexDirection: "row", gap: 12, padding: 16 },
  item: { borderRadius: 14, borderWidth: 1, gap: 8, padding: 14 },
  overlay: { flex: 1, justifyContent: "flex-end", paddingHorizontal: 12 },
  panel: { borderRadius: 20, height: "90%", overflow: "hidden" },
  row: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
  scrim: { ...StyleSheet.absoluteFillObject, opacity: 0.5 },
  title: { flex: 1 },
})
