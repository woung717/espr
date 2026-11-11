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
  s.dependency 'ExpoModulesCore'
  s.source_files = 'ios/**/*.{h,m,mm,swift}'
end
