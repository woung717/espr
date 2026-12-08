import { Pressable, StyleSheet, View } from "react-native"
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { TextField } from "@/components/TextField"
import { translationsFor } from "@/i18n"
import { useAppTheme } from "@/theme/context"

import type { AutomaticExtractionSection } from "./AutomaticExtractionSettings"
import type { RecipeValues } from "./automaticProfile"

/** Readings, recipe summary and start controls for automatic extraction. */
export function ExtractionSetupCard({
  korean,
  connected,
  devSimulation,
  active,
  busy,
  requesting,
  cooling,
  ready,
  temperatureText,
  temperatureUnit,
  weightText,
  selectedRecipe,
  recipeTemperatureText,
  settingsAvailable,
  dose,
  target,
  mode,
  error,
  onChangeDose,
  onNudgeDose,
  onChangeTarget,
  onNudgeTarget,
  onChangeMode,
  onSelectSection,
  onConnect,
  onStart,
}: {
  korean: boolean
  connected: boolean
  devSimulation: boolean
  active: boolean
  busy: boolean
  requesting: boolean
  cooling: boolean
  ready: boolean
  temperatureText: string | number
  temperatureUnit: string
  weightText: string
  selectedRecipe: RecipeValues
  recipeTemperatureText: string
  settingsAvailable: boolean
  dose: string
  target: string
  mode: "hotExtraction" | "onlyExtraction"
  error?: string
  onChangeDose: (value: string) => void
  onNudgeDose: (delta: number) => void
  onChangeTarget: (value: string) => void
  onNudgeTarget: (delta: number) => void
  onChangeMode: (mode: "hotExtraction" | "onlyExtraction") => void
  onSelectSection: (section: AutomaticExtractionSection) => void
  onConnect: () => void
  onStart: () => void
}) {
  const { colors } = useAppTheme().theme
  const t = translationsFor(korean ? "ko" : "en").extraction
  const ratioText =
    Number.isFinite(Number(dose)) && Number(dose) > 0
      ? (Number(target) / Number(dose)).toFixed(1)
      : "—"
  const settingMetric = (
    label: string,
    value: string,
    testID: string,
    section: AutomaticExtractionSection,
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      accessibilityState={{ disabled: !settingsAvailable }}
      disabled={!settingsAvailable}
      onPress={() => onSelectSection(section)}
      style={styles.settingsMetric}
    >
      <Text text={label} size="xxs" style={{ color: colors.textDim }} />
      <View
        style={[
          styles.settingsValue,
          { borderBottomColor: settingsAvailable ? colors.tint : colors.textDim },
        ]}
      >
        <Text
          testID={testID}
          text={value}
          weight="semiBold"
          numberOfLines={1}
          style={{ color: settingsAvailable ? colors.tint : colors.text }}
        />
      </View>
    </Pressable>
  )
  return (
    <>
      <View style={[styles.automaticCard, { backgroundColor: colors.surfaceMuted }]}>
        <View style={styles.readings}>
          <View
            accessible
            accessibilityLabel={`${t.machine}: ${temperatureText}°${temperatureUnit}`}
            style={styles.reading}
          >
            <Text text={t.machine} size="xxs" style={{ color: colors.textDim }} />
            <Text
              text={`${temperatureText}°${temperatureUnit}`}
              preset="subheading"
              weight="semiBold"
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
            />
          </View>
          <View style={[styles.readingDivider, { backgroundColor: colors.textDim }]} />
          <View accessible accessibilityLabel={`${t.scale}: ${weightText}`} style={styles.reading}>
            <Text text={t.scale} size="xxs" style={{ color: colors.textDim }} />
            <Text
              testID="automatic-scale-reading"
              text={weightText}
              preset="subheading"
              weight="semiBold"
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
            />
          </View>
        </View>
      </View>

      {connected && (
        <View style={[styles.settingsCard, { backgroundColor: colors.surfaceMuted }]}>
          <View style={styles.settingsMetrics}>
            {settingMetric(
              t.targetTemperature,
              recipeTemperatureText,
              "automatic-recipe-temperature",
              "temperature",
            )}
            <View style={[styles.settingsDivider, { backgroundColor: colors.textDim }]} />
            {settingMetric(
              t.pressure,
              selectedRecipe.pressure == null ? "—" : String(selectedRecipe.pressure),
              "automatic-recipe-pressure",
              "pressure",
            )}
            <View style={[styles.settingsDivider, { backgroundColor: colors.textDim }]} />
            {settingMetric(
              t.time,
              selectedRecipe.extraction == null ? "—" : `${selectedRecipe.extraction} s`,
              "automatic-recipe-time",
              "extraction",
            )}
          </View>
          <View style={styles.settingsMetrics}>
            {settingMetric(
              t.preinfusion,
              selectedRecipe.soaking == null ? "—" : `${selectedRecipe.soaking} s`,
              "automatic-recipe-soaking",
              "preinfusion",
            )}
            <View style={[styles.settingsDivider, { backgroundColor: colors.textDim }]} />
            {settingMetric(
              t.preinfusionWait,
              selectedRecipe.standstill == null ? "—" : `${selectedRecipe.standstill} s`,
              "automatic-recipe-standstill",
              "wait",
            )}
          </View>
        </View>
      )}

      {connected ? (
        <>
          <View style={styles.brewFields}>
            <View style={styles.field}>
              <Text text={t.dose} size="xxs" style={{ color: colors.textDim }} />
              <View style={[styles.stepper, { backgroundColor: colors.surfaceMuted }]}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t.decreaseDose}
                  disabled={busy}
                  onPress={() => onNudgeDose(-0.5)}
                  style={[styles.stepButton, { backgroundColor: colors.surface }]}
                >
                  <Feather
                    name="minus"
                    size={16}
                    color={requesting ? colors.textDim : colors.text}
                  />
                </Pressable>
                <TextField
                  containerStyle={styles.stepperField}
                  inputWrapperStyle={[
                    styles.stepperWrapper,
                    { backgroundColor: colors.transparent },
                  ]}
                  style={styles.stepperInput}
                  accessibilityLabel={t.dose}
                  value={dose}
                  onChangeText={onChangeDose}
                  editable={!busy}
                  keyboardType="decimal-pad"
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t.increaseDose}
                  disabled={busy}
                  onPress={() => onNudgeDose(0.5)}
                  style={[styles.stepButton, { backgroundColor: colors.surface }]}
                >
                  <Feather
                    name="plus"
                    size={16}
                    color={requesting ? colors.textDim : colors.text}
                  />
                </Pressable>
              </View>
            </View>
            <Text
              text={`1 : ${ratioText}`}
              size="xxs"
              weight="bold"
              style={[styles.ratio, { color: colors.tint }]}
            />
            <View style={styles.field}>
              <Text text={t.target} size="xxs" style={{ color: colors.textDim }} />
              <View style={[styles.stepper, { backgroundColor: colors.surfaceMuted }]}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t.decreaseTarget}
                  disabled={busy}
                  onPress={() => onNudgeTarget(-1)}
                  style={[styles.stepButton, { backgroundColor: colors.surface }]}
                >
                  <Feather
                    name="minus"
                    size={16}
                    color={requesting ? colors.textDim : colors.text}
                  />
                </Pressable>
                <TextField
                  containerStyle={styles.stepperField}
                  inputWrapperStyle={[
                    styles.stepperWrapper,
                    { backgroundColor: colors.transparent },
                  ]}
                  style={styles.stepperInput}
                  accessibilityLabel={t.target}
                  value={target}
                  onChangeText={onChangeTarget}
                  editable={!busy}
                  keyboardType="decimal-pad"
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t.increaseTarget}
                  disabled={busy}
                  onPress={() => onNudgeTarget(1)}
                  style={[styles.stepButton, { backgroundColor: colors.surface }]}
                >
                  <Feather
                    name="plus"
                    size={16}
                    color={requesting ? colors.textDim : colors.text}
                  />
                </Pressable>
              </View>
            </View>
          </View>
          <View
            style={[
              styles.modes,
              { backgroundColor: colors.surfaceMuted, borderColor: colors.border },
            ]}
          >
            {(["hotExtraction", "onlyExtraction"] as const).map((value) => {
              const selected = mode === value
              return (
                <Pressable
                  key={value}
                  accessibilityRole="radio"
                  accessibilityState={{
                    checked: selected,
                    disabled: busy,
                  }}
                  disabled={busy}
                  onPress={() => onChangeMode(value)}
                  style={[
                    styles.mode,
                    {
                      backgroundColor: selected ? colors.tintInactive : colors.transparent,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.modeIcon,
                      {
                        backgroundColor: selected ? colors.tint : colors.surface,
                      },
                    ]}
                  >
                    <MaterialCommunityIcons
                      name="coffee-maker"
                      size={18}
                      color={selected ? colors.onTint : colors.textDim}
                    />
                    {value === "hotExtraction" && (
                      <MaterialCommunityIcons
                        name="thermometer"
                        size={11}
                        color={selected ? colors.onTint : colors.textDim}
                        style={styles.modeHeat}
                      />
                    )}
                  </View>
                  <Text
                    text={value === "onlyExtraction" ? t.brew : t.heated}
                    size="xs"
                    weight="semiBold"
                    style={[styles.modeLabel, { color: selected ? colors.tint : colors.text }]}
                  />
                </Pressable>
              )
            })}
          </View>
          <Button
            preset="filled"
            testID="automatic-start"
            text={t.start}
            disabled={!ready || busy}
            onPress={onStart}
            LeftAccessory={(props) => (
              <Feather name="play" size={16} color={colors.onTint} style={props.style} />
            )}
            style={styles.startButton}
          />
          {cooling && (
            <Text
              testID="automatic-cooling"
              text={t.waitingForCooling}
              size="xs"
              style={[styles.centered, { color: colors.textDim }]}
            />
          )}
          {!devSimulation && (
            <Text
              text={t.requirement}
              size="xxs"
              style={[styles.centered, { color: colors.textDim }]}
            />
          )}
        </>
      ) : (
        <View testID="automatic-connection-placeholder" style={styles.connectionPlaceholder}>
          <View style={[styles.connectionIcon, { backgroundColor: colors.tintInactive }]}>
            <Feather name="bluetooth" size={28} color={colors.tint} />
          </View>
          <Text
            text={t.connectionRequired}
            preset="subheading"
            weight="semiBold"
            style={styles.centered}
          />
          <Text
            text={t.connectBoth}
            size="xs"
            style={[styles.centered, { color: colors.textDim }]}
          />
          <Button text={t.connectDevices} onPress={onConnect} style={styles.connectButton} />
        </View>
      )}
      {active && (
        <Text text={t.foreground} size="xxs" style={[styles.centered, { color: colors.textDim }]} />
      )}
      {error && <Text text={error} accessibilityRole="alert" style={{ color: colors.error }} />}
    </>
  )
}

const styles = StyleSheet.create({
  automaticCard: { borderRadius: 16, gap: 10, paddingHorizontal: 12, paddingVertical: 8 },
  brewFields: { alignItems: "center", flexDirection: "row", gap: 9 },
  centered: { textAlign: "center" },
  connectButton: { alignSelf: "stretch", marginTop: 2 },
  connectionIcon: {
    alignItems: "center",
    borderRadius: 24,
    height: 52,
    justifyContent: "center",
    width: 52,
  },
  connectionPlaceholder: {
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 36,
  },
  field: { flex: 1, gap: 6, minWidth: 0 },
  mode: {
    alignItems: "center",
    borderRadius: 12,
    flex: 1,
    flexDirection: "row",
    gap: 9,
    minWidth: 0,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  modeHeat: { bottom: 0, position: "absolute", right: 0 },
  modeIcon: {
    alignItems: "center",
    borderRadius: 9,
    height: 28,
    justifyContent: "center",
    width: 28,
  },
  modeLabel: { flexShrink: 1, lineHeight: 15 },
  modes: {
    borderRadius: 16,
    borderWidth: 1,
    flexDirection: "row",
    gap: 4,
    paddingHorizontal: 4,
    paddingVertical: 3,
  },
  ratio: { alignSelf: "flex-end", marginBottom: 13 },
  reading: {
    alignItems: "center",
    flex: 1,
    gap: 2,
    justifyContent: "center",
    minWidth: 0,
    paddingHorizontal: 2,
  },
  readingDivider: { alignSelf: "stretch", width: StyleSheet.hairlineWidth },
  readings: { flexDirection: "row" },
  settingsCard: { borderRadius: 16, gap: 10, padding: 12 },
  settingsDivider: { alignSelf: "stretch", width: StyleSheet.hairlineWidth },
  settingsMetric: { alignItems: "center", flex: 1, gap: 2, minWidth: 0 },
  settingsMetrics: { flexDirection: "row" },
  settingsValue: {
    alignItems: "center",
    borderBottomWidth: 1,
    borderStyle: "dashed",
    flexDirection: "row",
    gap: 4,
    paddingBottom: 1,
  },
  startButton: { borderRadius: 16, minHeight: 52 },
  stepButton: {
    alignItems: "center",
    borderRadius: 9,
    height: 30,
    justifyContent: "center",
    width: 30,
  },
  stepper: { alignItems: "center", borderRadius: 12, flexDirection: "row", padding: 4 },
  stepperField: { flex: 1, minWidth: 0 },
  stepperInput: {
    fontSize: 21,
    height: 34,
    letterSpacing: -0.5,
    lineHeight: 26,
    paddingHorizontal: 0,
    paddingVertical: 0,
    textAlign: "center",
  },
  stepperWrapper: {
    borderRadius: 0,
    borderWidth: 0,
    minHeight: 34,
  },
})
