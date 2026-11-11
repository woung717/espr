import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const cache = join(root, ".cache", "native-tools")
const tools = {
  swift: {
    version: "0.64.6",
    url: "https://github.com/nicklockwood/SwiftFormat/releases/download/0.64.6/swiftformat.zip",
    sha256: "70e6b2057647fb1c54d620ebbb6649274de56534c57f91f67461a129ebaaba3e",
    name: "swiftformat.zip",
  },
  kotlin: {
    version: "1.8.0",
    url: "https://github.com/ktlint/ktlint/releases/download/1.8.0/ktlint",
    sha256: "a3fd620207d5c40da6ca789b95e7f823c54e854b7fade7f613e91096a3706d75",
    name: "ktlint.jar",
  },
}
const [kind, ...args] = process.argv.slice(2)
const tool = tools[kind]
if (!tool) throw new Error("Expected swift or kotlin")
mkdirSync(cache, { recursive: true })
const archive = join(cache, `${tool.version}-${tool.name}`)
if (!existsSync(archive)) {
  const response = await fetch(tool.url)
  if (!response.ok) throw new Error(`Tool download failed: HTTP ${response.status}`)
  const data = Buffer.from(await response.arrayBuffer())
  if (createHash("sha256").update(data).digest("hex") !== tool.sha256)
    throw new Error("Tool checksum mismatch")
  writeFileSync(`${archive}.tmp`, data)
  renameSync(`${archive}.tmp`, archive)
}
if (createHash("sha256").update(readFileSync(archive)).digest("hex") !== tool.sha256)
  throw new Error("Cached tool checksum mismatch")
let command
let options
if (kind === "swift") {
  if (process.platform !== "darwin")
    throw new Error("This pinned SwiftFormat artifact requires macOS")
  const destination = join(cache, `swiftformat-${tool.version}`)
  mkdirSync(destination, { recursive: true })
  command = join(destination, "swiftformat")
  if (!existsSync(command)) {
    const result = spawnSync("unzip", ["-q", archive, "-d", destination], { stdio: "inherit" })
    if (result.status !== 0) process.exit(result.status ?? 1)
    chmodSync(command, 0o755)
  }
  options = ["modules/device-session/ios", "--config", ".swiftformat", ...args]
} else {
  command = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin", "java") : "java"
  options = [
    "-jar",
    archive,
    ...args,
    "modules/device-session/**/*.kt",
    "modules/device-session/**/*.kts",
  ]
}
const result = spawnSync(command, options, { cwd: root, stdio: "inherit" })
if (result.error) throw result.error
process.exit(result.status ?? 1)
