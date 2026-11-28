import * as Application from "expo-application"

/** Dev/debug builds use the `_dev` application suffix and may simulate automatic extraction. */
export function isDevelopmentApp() {
  try {
    if (__DEV__) return true
    const applicationId = Application.applicationId ?? ""
    const applicationName = Application.applicationName ?? ""
    return (
      applicationId.endsWith("_dev") ||
      applicationName.endsWith("-dev") ||
      applicationName.endsWith(" dev")
    )
  } catch {
    return false
  }
}
