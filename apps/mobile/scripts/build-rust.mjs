import { existsSync, mkdirSync, copyFileSync } from "node:fs"
import { resolve, join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"
const mobile = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const repo = resolve(mobile, "../..")
const manifest = join(repo, "apps/native/extraction-core/Cargo.toml")
const env = { ...process.env, PATH: `/opt/homebrew/opt/rustup/bin:${process.env.PATH}` }
const run = (cmd, args, overrides = {}) => {
  const r = spawnSync(cmd, args, { cwd: repo, env: { ...env, ...overrides }, stdio: "inherit" })
  if (r.error) throw r.error
  if (r.status !== 0) process.exit(r.status ?? 1)
}
const platform = process.argv[2]
if (platform === "android") {
  const ndk =
    process.env.ANDROID_NDK_HOME ||
    join(
      process.env.ANDROID_HOME || join(process.env.HOME, "Library/Android/sdk"),
      "ndk/27.1.12297006",
    )
  const bin = join(
    ndk,
    "toolchains/llvm/prebuilt",
    process.platform === "darwin" ? "darwin-x86_64" : "linux-x86_64",
    "bin",
  )
  const mappings = {
    "arm64-v8a": ["aarch64-linux-android", "aarch64-linux-android24"],
    "armeabi-v7a": ["armv7-linux-androideabi", "armv7a-linux-androideabi24"],
    "x86_64": ["x86_64-linux-android", "x86_64-linux-android24"],
    "x86": ["i686-linux-android", "i686-linux-android24"],
  }
  for (const abi of (process.argv[3] || "arm64-v8a,armeabi-v7a,x86_64").split(",")) {
    const [target, clang] = mappings[abi] ?? []
    if (!target || !existsSync(join(bin, `${clang}-clang`)))
      throw new Error(`Unsupported ABI or missing NDK: ${abi}`)
    const targetDir = join(mobile, ".cache/rust")
    run(
      "cargo",
      [
        "build",
        "--locked",
        "--release",
        "--manifest-path",
        manifest,
        "--target",
        target,
        "--target-dir",
        targetDir,
      ],
      {
        [`CARGO_TARGET_${target.toUpperCase().replaceAll("-", "_")}_LINKER`]: join(
          bin,
          `${clang}-clang`,
        ),
      },
    )
    const output = join(mobile, "modules/device-session/android/build/rust", abi)
    mkdirSync(output, { recursive: true })
    copyFileSync(
      join(targetDir, target, "release/libespr_extraction_core.a"),
      join(output, "libespr_extraction_core.a"),
    )
  }
} else if (platform === "ios") {
  const sdk = process.env.PLATFORM_NAME || "iphoneos"
  const architectures = (process.env.ARCHS || "arm64").split(" ")
  const output =
    process.env.ESPR_RUST_OUTPUT_DIR ||
    process.env.TARGET_BUILD_DIR ||
    join(mobile, ".cache/rust-ios")
  mkdirSync(output, { recursive: true })
  const libraries = []
  for (const architecture of architectures) {
    const target = sdk.includes("simulator")
      ? architecture === "x86_64"
        ? "x86_64-apple-ios"
        : "aarch64-apple-ios-sim"
      : "aarch64-apple-ios"
    const targetDir = join(mobile, ".cache/rust-ios-target")
    run("cargo", [
      "build",
      "--locked",
      "--release",
      "--manifest-path",
      manifest,
      "--target",
      target,
      "--target-dir",
      targetDir,
    ])
    libraries.push(join(targetDir, target, "release/libespr_extraction_core.a"))
  }
  run("xcrun", [
    "lipo",
    "-create",
    ...libraries,
    "-output",
    join(output, "libespr_extraction_core.a"),
  ])
} else {
  const args =
    platform === "fmt"
      ? ["fmt", "--manifest-path", manifest, ...process.argv.slice(3)]
      : platform === "lint"
        ? ["clippy", "--manifest-path", manifest, "--all-targets", "--", "-D", "warnings"]
        : platform === "test"
          ? ["test", "--manifest-path", manifest]
          : platform === "build"
            ? ["build", "--manifest-path", manifest]
            : null
  if (!args) throw new Error("Expected android, ios, fmt, lint, test or build")
  run("cargo", args)
}
