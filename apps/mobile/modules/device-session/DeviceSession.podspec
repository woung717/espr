require 'json'
Pod::Spec.new do |s|
  s.name = 'DeviceSession'
  s.version = '0.1.0'
  s.summary = 'Native HappyGo and Black Mirror registration sessions'
  s.description = s.summary
  s.license = { :type => 'MIT' }
  s.author = 'espr'
  s.homepage = 'https://github.com/woung717/espr'
  s.platforms = { :ios => '15.1' }
  s.swift_version = '5.9'
  s.source = { :git => 'https://github.com/woung717/espr.git' }
  s.static_framework = true
  s.libraries = 'espr_extraction_core'
  s.user_target_xcconfig = {
    'LIBRARY_SEARCH_PATHS' => '$(inherited) "$(PODS_CONFIGURATION_BUILD_DIR)/espr-rust"'
  }
  s.dependency 'ExpoModulesCore'
  s.source_files = 'ios/**/*.{h,m,mm,swift}', 'Core/Sources/DeviceSessionCore/*.swift'
  s.preserve_paths = 'ios/ffi/module.modulemap'
  s.pod_target_xcconfig = {
    'SWIFT_INCLUDE_PATHS' => '$(inherited) "$(PODS_TARGET_SRCROOT)/ios/ffi"',
    'LIBRARY_SEARCH_PATHS' => '$(inherited) "$(PODS_CONFIGURATION_BUILD_DIR)/espr-rust"',
    'OTHER_LDFLAGS' => '$(inherited) -lespr_extraction_core',
    'ENABLE_USER_SCRIPT_SANDBOXING' => 'NO'
  }
  s.script_phase = {
    :name => 'Build Rust extraction core',
    :script => 'export ESPR_RUST_OUTPUT_DIR="$PODS_CONFIGURATION_BUILD_DIR/espr-rust"; node "$PODS_TARGET_SRCROOT/../../scripts/build-rust.mjs" ios',
    :execution_position => :before_compile,
    :always_out_of_date => '1',
    :output_files => ['$(PODS_CONFIGURATION_BUILD_DIR)/espr-rust/libespr_extraction_core.a']
  }
end
