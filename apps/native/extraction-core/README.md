# Native extraction core

Rust owns automatic extraction's protocol decoding, causal features, prediction, stop decisions,
command framing and learning. It decodes HappyGo machine frames plus Black Mirror, BOOKOO
Themis Ultra/Mini, and Felicita Arc/Parallel/Incline scale notifications. Kotlin/Swift retain the
existing single GATT owner and execute Rust's write actions directly. React Native receives display
snapshots; it does not schedule the stop write. Normal registration, settings and manual controls
continue through the existing driver packages.

## Build and checks

Install rustup, then run `rustup show` from the repository root to install the toolchain pinned in
`rust-toolchain.toml`. This includes rustfmt and Clippy. Android additionally requires NDK
27.1.12297006 and Rust targets matching the requested ABIs:

```sh
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
npm --prefix apps/mobile run android -- --device
```

Gradle builds the static Rust library before CMake links the JNI bridge. The default ABIs are
arm64-v8a, armeabi-v7a and x86_64; `reactNativeArchitectures` restricts both Rust and CMake. For an
x86 build also install `i686-linux-android`. Set `ANDROID_NDK_HOME` to override the NDK location.

For iOS install full Xcode and the required Rust targets:

```sh
rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
npm --prefix apps/mobile run ios
```

The CocoaPods build phase links a Rust static library matching the current platform/architectures.
A native rebuild is required after this migration; Metro reload alone cannot add the native bridge.

```sh
npm run format                  # TS, Kotlin, Swift and Rust
npm run lint                    # Includes rustfmt --check and Clippy -D warnings
npm run test:rust                # Protocol, state machine, numerical parity regressions
```

## Numerical implementation

The current thirteen-feature schema-9 RLS update uses ndarray 0.17, without an external BLAS
dependency. Schema 9 keeps the intercept, recent and mean flow, outflow duration, yield, dose,
pre-infusion time/wait, target temperature, pressure setting, control-flow trend, control-flow/mean
ratio and measured temperature. Measurement latency, availability flags and the near-constant
diagnostics stay in the raw records but are not model inputs. Recent flow is the one-second mean of
scale-reported flow, falling back to the regression control flow when a scale does not report it.
The prior is a 10.3 g intercept with variance 1.0; recent flow starts at zero with variance 4.0
after `flow / 3` normalization, and other variance is 0.2. The update uses observation-noise
regularization 0.1, forgetting factor 0.99, an innovation bound of ±8 g and the existing covariance
normalization. Initial models, prediction, incremental learning and full rebuilds all use the same
thirteen coordinates. Schema-6 and schema-7 records replay by projecting their frozen features;
schema-8 records recover the three restored coordinates from accepted samples. Stored older-schema
models reset to the new prior because the coordinate set changed. Existing history is not rewritten.
The following implementation comparison used the former 32-feature schema. Both candidate
implementations used the same regularization, forgetting factor, innovation bound and covariance
normalization. The benchmark included conversion to/from the existing persisted Vec schema.

A release-mode comparison on the development Mac on 2026-11-14 used 1,000 warm-up updates followed
by five rounds of 100,000 updates per implementation. Median results were 1,540 ns/update for
ndarray and 1,772 ns/update for nalgebra's fixed-size SMatrix/SVector (about 13% less elapsed time
for ndarray in that run). These are host measurements, not Android performance claims. RLS learns
once after a verified shot; this difference is not a claim of a measurable BLE response improvement.
The benchmark and temporary Swift host harness were removed after validation at the user's request.
Only ndarray remains a production dependency. Android debug module/app builds passed for all three
default ABIs, and the packaged Kotlin/JNI/Rust entry point was called successfully on the connected
Android device without actuating equipment. The temporary device harness was removed as well.

The migration fixture retains the former TypeScript feature values for the thirteen retained
coordinates. Schema-9 features, prediction and learning expectations were independently regenerated
with NumPy. Retained features, coefficients and covariance entries are checked at 1e-10 tolerance.
Migration tests cover schema-6/schema-7/schema-8 feature projection, reported-flow replay,
schema-8 recovered trend/ratio/temperature, old-catalog reset and full rebuilding without rewriting
old records. The duplicate TypeScript controller, math, onset detection, model
initialization/validation and RTT collector were removed. Rust is the sole implementation; TS
retains the UI adapter, device-context mapping and legacy reads. Library context:
[nalgebra fixed-size storage](https://www.nalgebra.rs/docs/user_guide/vectors_and_matrices/) and
[ndarray arrays](https://docs.rs/ndarray/latest/ndarray/struct.ArrayBase.html).

## Ownership and failure behavior

Each controller captures the current machine and scale connection tokens. The host rejects ordinary
JS reads, writes and disconnects for these reserved links until control finishes. Native receive
callbacks timestamp notifications before sending them to Rust, before forwarding display data to JS.
The native BLE queue drives a 50 ms watchdog. Writes require both GATT completion and a matching
protocol response before the next command; machine commands are spaced by 180 ms and scale
commands by 100 ms. Stops are latched; a lost stop receipt leads to status queries, not mutation replay.

The C ABI accepts JSON events and returns JSON action/snapshot batches. It catches Rust panics and
requires each returned allocation to be freed exactly once. Native hosts persist coalesced records on
separate ordered I/O queues. Records contain raw native packets, receive/process timestamps,
accepted samples, decision features and the learned model. Before each shot, Rust queries machine
status five times, then queries scale battery five times when the scale supports a query, and uses
each set's median RTT as a fixed query feature for that shot. It then tares and starts extraction.
Prior RTTs are never loaded or supplied by JS; actual start/stop RTTs are measured separately when
those operations occur. Failed or timed-out preflight queries abort before tare/start. Raw
five-sample sets and their medians are retained in `summary.preflightRtt`. OLD_DOUBLE, BOOKOO and
Felicita have no scale query command: their scale RTT remains unavailable while machine preflight
and automatic tare still run. BOOKOO and Felicita tares are confirmed by GATT write completion plus
a fresh within-tolerance weight; BOOKOO frames also supply reported flow, while Felicita falls back
to regression control flow. The learned model is committed in the
same atomic record as its training label. Only completed, stop-confirmed shots with at least
five seconds between extraction start and stop are archived automatically. Live snapshots remain
in memory; failures with samples can be saved explicitly above the graph. These manually saved
faults carry `manuallySaved: true` and never train. Other failed, interrupted and shorter shots
are not persisted or trained. Native history listing uses
the shared Rust retention policy, including for older files.

Background entry currently requests a native stop. This removes reliance on JS for that request,
but does not provide an Android foreground service, iOS background execution entitlement, or a
guarantee after force termination. Real device extraction accuracy and platform background behavior
still require hardware validation. Full iOS compilation requires Xcode; Foundation/CoreBluetooth
Swift typechecking and a real Swift/Rust C ABI host simulation were validated on this environment.


## History maintenance

`historyRetrain`, `historyDelete`, `historyModel` and `historyCommitModel` run on the native ordered
I/O queue outside the live-controller registry lock. Rebuilding starts from the prior and uses
chronological, deduplicated, eligible decision snapshots, with the live learning eligibility rule.
`models/state.json` atomically stores the authoritative models and seen IDs. Record deletion first
snapshots existing models so deleting history does not roll back coefficients; rebuilding then
excludes deleted records. A catalog survives app restarts and suppresses fallback to older history
or legacy models. An empty rebuild resets to priors. See the history-maintenance section in
[`automatic-extraction.md`](../../../docs/implementation/automatic-extraction.md) for lifecycle and validation.
