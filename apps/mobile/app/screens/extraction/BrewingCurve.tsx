import { memo, useState } from "react"
import { Modal, Pressable, StyleSheet, View } from "react-native"
import { Feather } from "@expo/vector-icons"
import { SafeAreaView } from "react-native-safe-area-context"

import { Text } from "@/components/Text"
import type { ExtractionSample } from "@/services/extraction/types"

import { chartAxes, chartSamples, chartTime } from "./chartGeometry"

const ink = {
  background: "#111113",
  white: "#FFFFFF",
  marker: "#89909A",
  grid: "#1D2630",
  text: "#9CA3AF",
  yield: "#FBBF24",
  flow: "#FF7A33",
}
const HEIGHT = 160
interface Props {
  samples: ExtractionSample[]
  stopElapsedMs?: number
}

/** Dual axes, colors, frame, legend toggles and endpoints mirror Blackmirror's Brewing Data. */
export const BrewingCurve = memo(function BrewingCurve(props: Props) {
  const [expanded, setExpanded] = useState(false)
  return (
    <>
      <Plot {...props} onExpand={() => setExpanded(true)} />
      <Modal visible={expanded} animationType="fade" onRequestClose={() => setExpanded(false)}>
        <SafeAreaView style={styles.fullscreen}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close graph"
            onPress={() => setExpanded(false)}
            style={styles.close}
          >
            <Feather name="x" color={ink.text} size={24} />
          </Pressable>
          <Plot {...props} tall onExpand={() => setExpanded(false)} />
        </SafeAreaView>
      </Modal>
    </>
  )
})
function Plot({
  samples,
  stopElapsedMs,
  onExpand,
  tall = false,
}: Props & { onExpand(): void; tall?: boolean }) {
  const [width, setWidth] = useState(0)
  const [showYield, setShowYield] = useState(true)
  const [showFlow, setShowFlow] = useState(true)
  const [cursor, setCursor] = useState<number>()
  const axes = chartAxes(samples)
  const selected = chartSamples(samples)
  const height = tall ? HEIGHT * 2 : HEIGHT
  const last = selected.at(-1)
  const focus =
    cursor == null
      ? undefined
      : samples.reduce<ExtractionSample | undefined>(
          (best, point) =>
            !best || Math.abs(point.elapsedMs - cursor) < Math.abs(best.elapsedMs - cursor)
              ? point
              : best,
          undefined,
        )
  const colorFor = (kind: "yield" | "flow") => ink[kind]
  const value = (point: ExtractionSample, kind: "yield" | "flow") =>
    kind === "yield" ? point.weightGrams : (point.reportedFlow ?? point.controlFlow ?? 0)
  const y = (point: ExtractionSample, kind: "yield" | "flow") =>
    height *
    (1 - Math.max(0, value(point, kind)) / (kind === "yield" ? axes.weightMax : axes.flowMax))
  const x = (point: ExtractionSample) => (point.elapsedMs / axes.durationMs) * width
  return (
    <View style={styles.card}>
      <Text text="Brewing Data" style={styles.heading} />
      <View style={styles.legend}>
        {(["yield", "flow"] as const).map((kind) => {
          const visible = kind === "yield" ? showYield : showFlow
          return (
            <Pressable
              key={kind}
              accessibilityRole="button"
              accessibilityLabel={kind === "yield" ? "Yield curve" : "Flow curve"}
              accessibilityState={{ selected: visible }}
              onPress={() => (kind === "yield" ? setShowYield(!showYield) : setShowFlow(!showFlow))}
              style={[
                styles.pill,
                {
                  borderColor: colorFor(kind),
                  backgroundColor: visible ? `${colorFor(kind)}55` : ink.background,
                },
              ]}
            >
              <Text
                text={kind === "yield" ? "Yield" : "Flow (yield)"}
                size="xs"
                style={{ color: colorFor(kind) }}
              />
            </Pressable>
          )
        })}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Expand graph"
          onPress={onExpand}
          style={styles.expand}
        >
          <Feather name="maximize" size={18} color={ink.text} />
        </Pressable>
      </View>
      {focus && (
        <Text
          text={`${chartTime(focus.elapsedMs)} · ${focus.weightGrams.toFixed(1)} g · ${(focus.reportedFlow ?? focus.controlFlow)?.toFixed(1) ?? "—"} g/s`}
          size="xs"
          style={styles.cursorText}
        />
      )}
      <View style={styles.axes}>
        <View style={[styles.axisLabels, { height }]}>
          <Text text="g" style={[styles.axisText, styles.unit]} />
          {[1, 2, 3, 4].map((i) => (
            <Text
              key={i}
              text={String(Number(((axes.weightMax * i) / 5).toFixed(1)))}
              style={[styles.axisText, { top: height * (1 - i / 5) - 8 }]}
            />
          ))}
        </View>
        <View style={styles.middle}>
          <View
            accessible
            accessibilityLabel="Yield and Flow graph"
            onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
            style={[styles.plot, { height }]}
          >
            {[1, 2, 3, 4].map((i) => (
              <View key={i} style={[styles.grid, { top: (height * i) / 5 }]} />
            ))}
            <View accessibilityLabel="yield curve" pointerEvents="none" />
            <View accessibilityLabel="flow curve" pointerEvents="none" />
            {(["flow", "yield"] as const).map(
              (kind) =>
                (kind === "yield" ? showYield : showFlow) && (
                  <View key={kind} pointerEvents="none" style={styles.canvas}>
                    {width > 0 &&
                      selected.slice(1).map((point, i) => {
                        const prior = selected[i],
                          x1 = x(prior),
                          x2 = x(point),
                          y1 = y(prior, kind),
                          y2 = y(point, kind)
                        const length = Math.hypot(x2 - x1, y2 - y1)
                        return (
                          <View
                            key={i}
                            style={[
                              styles.line,
                              {
                                left: (x1 + x2 - length) / 2,
                                top: (y1 + y2) / 2 - 0.5,
                                width: length + 0.5,
                                backgroundColor: colorFor(kind),
                                transform: [{ rotate: `${Math.atan2(y2 - y1, x2 - x1)}rad` }],
                              },
                            ]}
                          />
                        )
                      })}
                    {last && width > 0 && (
                      <View
                        style={[
                          styles.endpointGlow,
                          {
                            left: x(last) - 5,
                            top: y(last, kind) - 5,
                            backgroundColor: `${colorFor(kind)}44`,
                          },
                        ]}
                      >
                        <View style={[styles.endpoint, { backgroundColor: colorFor(kind) }]} />
                      </View>
                    )}
                  </View>
                ),
            )}
            {stopElapsedMs != null && (
              <View
                pointerEvents="none"
                style={[
                  styles.stop,
                  { left: Math.min(1, stopElapsedMs / axes.durationMs) * width },
                ]}
              />
            )}
            {focus && <View pointerEvents="none" style={[styles.cursor, { left: x(focus) }]} />}
            <Pressable
              accessibilityLabel="Inspect graph"
              onPress={(e) =>
                width && setCursor((e.nativeEvent.locationX / width) * axes.durationMs)
              }
              style={styles.canvas}
            />
          </View>
          <View style={styles.times}>
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <Text key={i} text={chartTime((axes.durationMs * i) / 5)} style={styles.timeText} />
            ))}
          </View>
        </View>
        <View style={[styles.axisLabels, { height }]}>
          <Text text="g/s" style={[styles.axisText, styles.unit]} />
          {[1, 2, 3, 4].map((i) => (
            <Text
              key={i}
              text={String(Number(((axes.flowMax * i) / 5).toFixed(1)))}
              style={[styles.axisText, { top: height * (1 - i / 5) - 8 }]}
            />
          ))}
        </View>
      </View>
    </View>
  )
}
const styles = StyleSheet.create({
  axes: { flexDirection: "row", paddingTop: 16 },
  axisLabels: { width: 28 },
  axisText: {
    color: ink.text,
    fontSize: 11,
    lineHeight: 16,
    position: "absolute",
    textAlign: "center",
    width: "100%",
  },
  canvas: { ...StyleSheet.absoluteFillObject },
  card: { backgroundColor: ink.background, borderRadius: 16, gap: 12, padding: 12 },
  close: { alignSelf: "flex-end", padding: 16 },
  cursor: {
    borderColor: ink.text,
    borderLeftWidth: 1,
    borderStyle: "dashed",
    bottom: 0,
    position: "absolute",
    top: 0,
  },
  cursorText: { color: ink.text },
  endpoint: { borderRadius: 4, height: 6, width: 6 },
  endpointGlow: {
    alignItems: "center",
    borderRadius: 5,
    height: 10,
    justifyContent: "center",
    position: "absolute",
    width: 10,
  },
  expand: { marginLeft: "auto", padding: 4 },
  fullscreen: { backgroundColor: ink.background, flex: 1, justifyContent: "center", padding: 12 },
  grid: { backgroundColor: ink.grid, height: 0.5, left: 0, position: "absolute", right: 0 },
  heading: { color: ink.white, fontSize: 15 },
  legend: { alignItems: "center", flexDirection: "row", gap: 8 },
  line: { borderRadius: 1, height: 1, position: "absolute" },
  middle: { flex: 1 },
  pill: { borderRadius: 20, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 2 },
  plot: { borderColor: ink.grid, borderWidth: 1 },
  stop: {
    borderColor: ink.marker,
    borderLeftWidth: 1,
    borderStyle: "dashed",
    bottom: 0,
    position: "absolute",
    top: 0,
  },
  timeText: { color: ink.text, fontSize: 10, lineHeight: 16 },
  times: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginHorizontal: -14,
    paddingTop: 4,
  },
  unit: { top: -8 },
})
