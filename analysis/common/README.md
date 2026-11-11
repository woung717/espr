# Shared Materials

- [Integrated mobile app issue specification](docs/MOBILE_APP_SPEC.md) — [GitHub #1](https://github.com/woung717/espr/issues/1), ready-for-agent
- [Integrated mobile app design](docs/MOBILE_APP_DESIGN.md) — requirements interview record
- [HappyGo and TIMEMORE integration design](docs/HAPPYGO_TIMEMORE_INTEGRATION.md)
- [Predictive extraction stop design](docs/PREDICTIVE_EXTRACTION_CONTROL_DESIGN.md)
- [Smart machine control research](docs/SMART_MACHINE_FLOW_CONTROL_RESEARCH.md)
- [Decent gravimetric control research](docs/research/decent-gravimetric-control.md)
- `tools/`: JADX, Java runtime, Androguard and Capstone Python environment, and Blutter.
- `research/`: external reference projects and pinned-version manifests for integration research.

The relocated Python environment has passed import checks, and console-script and activation paths have been updated. Blutter's Capstone dylib reference was updated and the executable was ad-hoc signed and verified. Existing Blutter CMake caches may retain old absolute paths; recreate the build directory before rebuilding. Historical tool logs retain their original records.
