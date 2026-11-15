const palette = {
  neutral100: "#FFFFFF",
  neutral200: "#F7F6F3",
  neutral300: "#E7E4DF",
  neutral400: "#D5D3CE",
  neutral500: "#929894",
  neutral600: "#727A75",
  neutral700: "#414944",
  neutral800: "#242825",
  neutral900: "#000000",

  primary100: "#FFF0EB",
  primary200: "#FBDDD1",
  primary300: "#F5B49B",
  primary400: "#F18A66",
  primary500: "#EF6434",
  primary600: "#C34A21",

  secondary100: "#EDF4F0",
  secondary200: "#D8E5DD",
  secondary300: "#9CB7A8",
  secondary400: "#6D907F",
  secondary500: "#4E7C65",

  accent100: "#FFEED4",
  accent200: "#FFE1B2",
  accent300: "#FDD495",
  accent400: "#FBC878",
  accent500: "#FFBB50",

  angry100: "#F2D6CD",
  angry500: "#C03403",

  overlay20: "rgba(25, 29, 27, 0.2)",
  overlay50: "rgba(25, 29, 27, 0.5)",
} as const

export const colors = {
  /**
   * The palette is available to use, but prefer using the name.
   * This is only included for rare, one-off cases. Try to use
   * semantic names as much as possible.
   */
  palette,
  surface: palette.neutral100,
  deviceSurface: "#F1EFEB",
  surfaceMuted: "#F1EFEB",
  heat: "#A66A21",
  heatBackground: "#FFF2D9",
  machineBorder: "#454E47",
  machineControl: "#343D36",
  success: palette.secondary500,
  successBackground: palette.secondary100,
  onTint: "#FFFFFF",
  machineSurface: "#252A27",
  machineText: "#F7F6F3",
  machineTextDim: "#ABB2AE",
  chartYield: "#EF6434",
  chartFlow: "#667D76",
  /**
   * A helper for making something see-thru.
   */
  scrim: "#191D1B",
  transparent: "rgba(0, 0, 0, 0)",
  /**
   * The default text color in many components.
   */
  text: palette.neutral800,
  /**
   * Secondary text information.
   */
  textDim: palette.neutral600,
  /**
   * The default color of the screen background.
   */
  background: palette.neutral200,
  /**
   * The default border color.
   */
  border: palette.neutral300,
  /**
   * The main tinting color.
   */
  tint: palette.primary500,
  /**
   * The inactive tinting color.
   */
  tintInactive: palette.primary100,
  /**
   * A subtle color used for lines.
   */
  separator: palette.neutral300,
  /**
   * Error messages.
   */
  error: palette.angry500,
  /**
   * Error Background.
   */
  errorBackground: palette.angry100,
} as const
