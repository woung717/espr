import { useEffect, useState } from "react"
import { Pressable, StyleSheet, View } from "react-native"
import { Feather } from "@expo/vector-icons"
import { useMMKVString } from "react-native-mmkv"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { TextField } from "@/components/TextField"
import type { ExtractionRecord } from "@/services/extraction/types"
import { useAppTheme } from "@/theme/context"
import { storage } from "@/utils/storage"

import { BrewingCurve } from "./BrewingCurve"
import { ExtractionHistoryModal } from "./ExtractionHistoryModal"
import { extractionLabels as labels } from "./extractionLabels"
import type { DeviceSession, SessionSnapshot } from "../../../modules/device-session/types"

export function AutomaticExtractionPanel({
  session,
  state,
  korean,
  onConnect,
}: {
  session: DeviceSession | null
  state: SessionSnapshot
  korean: boolean
  onConnect: () => void
}) {
  const { colors } = useAppTheme().theme
  const t = korean ? labels.ko : labels.en
  const [savedDose, saveDose] = useMMKVString("espr.extraction.dose.v1", storage)
  const initialDose =
    savedDose != null && Number(savedDose) >= 1 && Number(savedDose) <= 40 ? savedDose : "18"
  const [dose, setDose] = useState(initialDose)
  const [target, setTarget] = useState(String(Number(initialDose) * 2))
  const changeDose = (value: string) => {
    const normalized = value.replace(",", ".")
    setDose(normalized)
    if (
      Number.isFinite(Number(normalized)) &&
      Number(normalized) >= 1 &&
      Number(normalized) <= 40
    ) {
      saveDose(normalized)
      setTarget(String(Number(normalized) * 2))
    }
  }
  const [mode, setMode] = useState<"hotExtraction" | "onlyExtraction">("onlyExtraction")
  const [error, setError] = useState(false)
  const [requesting, setRequesting] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [record, setRecord] = useState<ExtractionRecord>()
  const [dismissedId, dismissResult] = useMMKVString("espr.extraction.dismissedResult.v1", storage)
  const shot = state.automaticExtraction
  const active = !!shot && !["completed", "fault"].includes(shot.phase)
  const showingShot = !!shot && (active || dismissedId !== shot.id)
  const showingSetup = !showingShot
  const machine = state.devices.find((d) => d.category === "machine" && d.registered && d.selected)
  const scale = state.devices.find((d) => d.category === "scale" && d.registered && d.selected)
  const connected =
    !!session &&
    state.bluetoothState === "poweredOn" &&
    !!machine &&
    machine.state === "ready" &&
    !!scale &&
    scale.state === "ready"
  const ready =
    connected &&
    !!machine &&
    !!scale &&
    [machine, scale].every((d) => d.state === "ready" && !d.initializing && !d.commandPending) &&
    Number.isFinite(Number(dose)) &&
    Number(dose) >= 1 &&
    Number(dose) <= 40 &&
    Number.isFinite(Number(target)) &&
    Number(target) >= 1 &&
    Number(target) <= 200
  useEffect(() => {
    if (!session) return
    let mounted = true
    const load = async () => {
      const id = shot?.id
      const record = id ? await session.getExtractionRecord(id) : undefined
      if (mounted) {
        setRecord(record)
      }
    }
    void load().catch(() => {})
    const timer = active ? setInterval(() => void load().catch(() => {}), 1000) : undefined
    return () => {
      mounted = false
      if (timer) clearInterval(timer)
    }
  }, [session, shot?.id, shot?.phase, active])
  const act = async (action: () => Promise<void>) => {
    setError(false)
    setRequesting(true)
    try {
      await action()
    } catch {
      setError(true)
    } finally {
      setRequesting(false)
    }
  }
  return (
    <>
      <View
        style={styles.panel}
        accessibilityElementsHidden={historyOpen}
        importantForAccessibility={historyOpen ? "no-hide-descendants" : "auto"}
      >
        <View style={styles.header}>
          <Text text={t.title} preset="subheading" />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t.history}
            hitSlop={8}
            onPress={() => setHistoryOpen(true)}
            style={styles.historyButton}
          >
            <Feather name="list" size={22} color={colors.text} />
          </Pressable>
        </View>
        {connected ? (
          <>
            {showingShot && shot && (
              <View style={styles.liveNumbers}>
                <View style={styles.metric}>
                  <Text text="Yield" size="xs" />
                  <Text
                    testID="automatic-yield"
                    text={`${(shot.finalGrams ?? shot.weightGrams).toFixed(1)} g`}
                    preset="heading"
                  />
                </View>
                <View style={styles.metric}>
                  <Text text="Flow" size="xs" />
                  <Text
                    testID="automatic-flow"
                    text={`${(active ? (scale?.flowGramsPerSecond ?? shot.controlFlow) : shot.controlFlow)?.toFixed(1) ?? "—"} g/s`}
                    preset="heading"
                  />
                </View>
              </View>
            )}
            {showingSetup && (
              <>
                <View style={styles.inputRow}>
                  <TextField
                    containerStyle={styles.inputColumn}
                    label={korean ? "원두 투입량 (g)" : "Dose (g)"}
                    value={dose}
                    onChangeText={changeDose}
                    editable={!requesting}
                    keyboardType="decimal-pad"
                  />
                  <Text text=":" size="md" style={styles.colon} />
                  <TextField
                    containerStyle={styles.inputColumn}
                    label={t.target}
                    value={target}
                    onChangeText={(value) => setTarget(value.replace(",", "."))}
                    editable={!active && !requesting}
                    keyboardType="decimal-pad"
                  />
                </View>
                <View style={styles.modes}>
                  {(["onlyExtraction", "hotExtraction"] as const).map((value) => (
                    <Pressable
                      key={value}
                      accessibilityRole="radio"
                      accessibilityState={{
                        checked: mode === value,
                        disabled: active || requesting,
                      }}
                      disabled={active || requesting}
                      onPress={() => setMode(value)}
                      style={[
                        styles.mode,
                        {
                          borderColor: mode === value ? colors.tint : colors.border,
                          backgroundColor: mode === value ? colors.tintInactive : colors.background,
                        },
                      ]}
                    >
                      <Text text={value === "onlyExtraction" ? t.brew : t.heated} />
                    </Pressable>
                  ))}
                </View>
              </>
            )}
            {active ? (
              <Button
                text={t.stop}
                disabled={shot?.phase === "stopping" || shot?.phase === "settling"}
                onPress={() => void act(() => session!.stopAutomaticExtraction())}
              />
            ) : showingShot ? (
              <Button
                text={t.back}
                onPress={() => {
                  if (shot) dismissResult(shot.id)
                  setError(false)
                }}
              />
            ) : showingSetup ? (
              <>
                <Button
                  text={t.start}
                  disabled={!ready || requesting}
                  onPress={() => {
                    void act(() =>
                      session!.startAutomaticExtraction({
                        machineId: machine!.id,
                        scaleId: scale!.id,
                        machineModel: machine!.model,
                        scaleModel: scale!.model,
                        doseGrams: Number(dose),
                        targetGrams: Number(target),
                        mode,
                      }),
                    )
                  }}
                />
              </>
            ) : null}
            {showingShot && shot && (
              <View style={[styles.result, { borderColor: colors.border }]}>
                <Text text={t.phases[shot.phase]} preset="bold" />
                {!active && shot.reason && (
                  <Text
                    text={t.reasons[shot.reason]}
                    style={{ color: shot.phase === "fault" ? colors.error : colors.textDim }}
                  />
                )}
                {!active && shot.errorGrams != null && (
                  <Text
                    text={`${t.delta} ${shot.errorGrams >= 0 ? "+" : ""}${shot.errorGrams.toFixed(1)} g`}
                  />
                )}
                {!active && <Text size="xs" text={shot.learningApplied ? t.trained : t.excluded} />}
                <Text
                  text={`${korean ? "투입량" : "Dose"} ${shot.doseGrams.toFixed(1)} g · ${t.target} ${shot.targetGrams.toFixed(1)} g`}
                  size="xs"
                />
                <Text text={`${t.prediction} ${shot.predictedFinalGrams?.toFixed(1) ?? "—"} g`} />
                <BrewingCurve
                  samples={
                    state.automaticExtractionSamples?.length
                      ? state.automaticExtractionSamples
                      : record?.summary.id === shot.id
                        ? record.samples
                        : []
                  }
                  stopElapsedMs={shot.stopElapsedMs}
                />
              </View>
            )}
            {showingSetup && (
              <Text size="xs" text={t.requirement} style={{ color: colors.textDim }} />
            )}
            {active && <Text size="xs" text={t.foreground} style={{ color: colors.textDim }} />}
            {error && (
              <Text text={t.error} accessibilityRole="alert" style={{ color: colors.error }} />
            )}
          </>
        ) : (
          <View
            testID="automatic-connection-placeholder"
            style={[styles.connectionPlaceholder, { borderColor: colors.border }]}
          >
            <Feather name="bluetooth" size={32} color={colors.tint} />
            <Text text={t.connectionRequired} preset="bold" style={styles.centered} />
            <Text text={t.connectBoth} style={[styles.centered, { color: colors.textDim }]} />
            <Button text={t.connectDevices} onPress={onConnect} />
          </View>
        )}
      </View>
      {historyOpen && (
        <ExtractionHistoryModal
          session={session}
          revision={shot ? `${shot.id}:${shot.phase}` : undefined}
          korean={korean}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </>
  )
}
const styles = StyleSheet.create({
  centered: { textAlign: "center" },
  colon: { paddingTop: 28 },
  connectionPlaceholder: {
    alignItems: "center",
    borderRadius: 16,
    borderWidth: 1,
    gap: 16,
    padding: 28,
  },
  header: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
  historyButton: { alignItems: "center", height: 40, justifyContent: "center", width: 40 },
  inputColumn: { flex: 1 },
  inputRow: { alignItems: "center", flexDirection: "row", gap: 10 },
  liveNumbers: { flexDirection: "row", gap: 16 },
  metric: { flex: 1, gap: 4 },
  mode: { alignItems: "center", borderRadius: 12, borderWidth: 1, flex: 1, padding: 12 },
  modes: { flexDirection: "row", gap: 8 },
  panel: { gap: 14 },
  result: { borderRadius: 16, borderWidth: 1, gap: 10, padding: 16 },
})
