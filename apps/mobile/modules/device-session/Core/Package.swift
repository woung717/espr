// swift-tools-version:5.9
import PackageDescription

let package = Package(
  name: "DeviceSessionCore",
  platforms: [.iOS(.v15), .macOS(.v12)],
  products: [.library(name: "DeviceSessionCore", targets: ["DeviceSessionCore"])],
  targets: [
    .target(name: "DeviceSessionCore"),
    // Xcode's XCTest module is unavailable in command-line-only toolchains, so keep these
    // checks as a small executable that fails with a non-zero exit code.
    .executableTarget(
      name: "DeviceSessionCoreChecks",
      dependencies: ["DeviceSessionCore"],
      path: "Tests/DeviceSessionCoreChecks"
    ),
  ]
)
