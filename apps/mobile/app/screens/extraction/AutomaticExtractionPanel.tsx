import { Pressable, StyleSheet, View, type StyleProp, type TextStyle } from "react-native"
import { Feather } from "@expo/vector-icons"

import { AppSheet } from "@/components/AppSheet"
import { MachinePresetList } from "@/components/equipment/MachinePresetList"
import { Text } from "@/components/Text"
import type { AutomaticExtractionSession, SessionSnapshot } from "@/services/devices/types"
import { useAppTheme } from "@/theme/context"

import { AutomaticExtractionSettings } from "./AutomaticExtractionSettings"
import { ExtractionCoolingSheet } from "./ExtractionCoolingSheet"
import { ExtractionHistoryModal } from "./ExtractionHistoryModal"
import { ExtractionResultSheet } from "./ExtractionResultSheet"
import { ExtractionSetupCard } from "./ExtractionSetupCard"
import { useAutomaticExtraction } from "./useAutomaticExtraction"

export function AutomaticExtractionPanel({
  session,
  state,
  korean,
  onConnect,
  title,
  titleStyle,
}: {
  session: AutomaticExtractionSession | null
  state: SessionSnapshot
  korean: boolean
  onConnect: () => void
  title: string
  titleStyle?: StyleProp<TextStyle>
}) {
  const { colors } = useAppTheme().theme
  const {
    t,
    equipmentT,
    dose,
    target,
    setTarget,
    changeDose,
    changeDoseBy,
    changeTargetBy,
    mode,
    setMode,
    error,
    setError,
    requesting,
    historyOpen,
    setHistoryOpen,
    settingsOpen,
    setSettingsOpen,
    settingsError,
    setSettingsError,
    settingsSection,
    setSettingsSection,
    settingsScrollRef,
    presetsOpen,
    setPresetsOpen,
    setLocalProfile,
    savedFailedId,
    setSavedFailedId,
    record,
    dismissResult,
    shot,
    timeline,
    active,
    busy,
    progressOpen,
    setProgressOpen,
    machine,
    scale,
    devSimulation,
    temperatureText,
    temperatureUnit,
    activeProfile,
    startProfile,
    selectedRecipe,
    recipeTemperatureText,
    weightText,
    settingsAvailable,
    presetAvailable,
    connected,
    ready,
    cooling,
    act,
    saveSettings,
    resultFlow,
  } = useAutomaticExtraction(session, state, korean)
  const modalOpen = historyOpen || settingsOpen || presetsOpen || progressOpen || cooling
  return (
    <>
      <View
        testID="automatic-page"
        style={styles.page}
        accessibilityElementsHidden={modalOpen}
        importantForAccessibility={modalOpen ? "no-hide-descendants" : "auto"}
      >
        <View style={styles.titleRow}>
          <Text
            testID="page-title"
            text={title}
            style={[titleStyle, { color: colors.text }]}
            weight="semiBold"
          />
          <View style={styles.headerActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.history}
              hitSlop={8}
              onPress={() => setHistoryOpen(true)}
              style={styles.headerButton}
            >
              <Feather name="list" size={21} color={colors.text} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.loadPreset}
              accessibilityState={{ disabled: !presetAvailable }}
              disabled={!presetAvailable}
              hitSlop={8}
              onPress={() => setPresetsOpen(true)}
              style={styles.headerButton}
            >
              <Feather
                name="folder"
                size={21}
                color={presetAvailable ? colors.text : colors.textDim}
              />
            </Pressable>
          </View>
        </View>

        <ExtractionSetupCard
          korean={korean}
          connected={connected}
          devSimulation={devSimulation}
          active={active}
          busy={busy}
          requesting={requesting}
          ready={ready}
          temperatureText={temperatureText}
          temperatureUnit={temperatureUnit}
          weightText={weightText}
          selectedRecipe={selectedRecipe}
          recipeTemperatureText={recipeTemperatureText}
          settingsAvailable={settingsAvailable}
          dose={dose}
          target={target}
          mode={mode}
          error={error}
          onChangeDose={changeDose}
          onNudgeDose={changeDoseBy}
          onChangeTarget={(value) => setTarget(value.replace(",", "."))}
          onNudgeTarget={changeTargetBy}
          onChangeMode={setMode}
          onSelectSection={(section) => {
            setSettingsError(undefined)
            setSettingsSection(section)
            setSettingsOpen(true)
          }}
          onConnect={onConnect}
          onStart={() => {
            void act(async () => {
              await session!.startAutomaticExtraction({
                machineId: machine?.id ?? "dev-machine",
                scaleId: scale?.id ?? "dev-simulation",
                doseGrams: Number(dose),
                targetGrams: Number(target),
                mode,
                ...(startProfile ? { profile: startProfile } : {}),
              })
            })
          }}
        />
      </View>
      {settingsOpen && activeProfile && (
        <AppSheet
          title={t.automaticSettings}
          onClose={() => {
            if (!requesting) setSettingsOpen(false)
          }}
          disabled={busy}
          error={settingsError}
          scrollRef={settingsScrollRef}
        >
          <AutomaticExtractionSettings
            profile={activeProfile}
            machine={machine}
            korean={korean}
            saving={requesting}
            initialSection={settingsSection}
            scrollRef={settingsScrollRef}
            onSave={(profile) => void saveSettings(profile)}
          />
        </AppSheet>
      )}
      {presetsOpen && machine && session && (
        <AppSheet
          title={t.loadPreset}
          onClose={() => setPresetsOpen(false)}
          disabled={busy}
          error={error}
        >
          <MachinePresetList
            presets={machine.presets ?? []}
            t={equipmentT}
            disabled={!settingsAvailable}
            onApply={(presetId) => {
              void act(async () => {
                await session.selectAutomaticExtractionPreset(machine.id, presetId)
                setLocalProfile(undefined)
                setPresetsOpen(false)
              })
            }}
            onRemove={(presetId) => {
              void act(() => session.removePreset(machine.id, presetId))
            }}
          />
        </AppSheet>
      )}
      {cooling && (
        <ExtractionCoolingSheet
          korean={korean}
          temperatureText={temperatureText}
          temperatureUnit={temperatureUnit}
          targetTemperatureText={recipeTemperatureText}
        />
      )}
      {progressOpen && shot && (
        <ExtractionResultSheet
          shot={shot}
          timeline={timeline}
          samples={
            state.automaticExtractionSamples?.length
              ? state.automaticExtractionSamples
              : record?.summary.id === shot.id
                ? record.samples
                : []
          }
          record={record}
          active={active}
          korean={korean}
          session={session}
          error={error}
          requesting={requesting}
          savedFailedId={savedFailedId}
          resultFlow={resultFlow}
          onStop={() => void act(() => session!.stopAutomaticExtraction())}
          onDismiss={() => {
            dismissResult(shot.id)
            setError(undefined)
            setProgressOpen(false)
          }}
          onSaveFailed={() =>
            void act(async () => {
              await session!.saveFailedExtractionRecord(shot.id)
              setSavedFailedId(shot.id)
            }, t.saveError)
          }
        />
      )}
      {historyOpen && (
        <ExtractionHistoryModal
          session={session}
          extractionActive={active}
          revision={shot ? `${shot.id}:${shot.phase}` : undefined}
          korean={korean}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </>
  )
}
const styles = StyleSheet.create({
  headerActions: { alignItems: "center", flexDirection: "row", gap: 2 },
  headerButton: { alignItems: "center", height: 40, justifyContent: "center", width: 40 },
  page: { gap: 16 },
  titleRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
  },
})
