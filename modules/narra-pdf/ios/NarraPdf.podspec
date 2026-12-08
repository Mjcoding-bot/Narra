Pod::Spec.new do |s|
  s.name = 'NarraPdf'
  s.version = '0.1.0'
  s.summary = 'On-device PDF text extraction for Narra'
  s.homepage = 'https://docs.expo.dev/modules/'
  s.license = { :type => 'UNLICENSED' }
  s.author = 'Narra'
  s.source = { :git => 'https://github.com/expo/expo.git' }
  s.platform = :ios, '16.4'
  s.swift_version = '5.9'
  s.static_framework = true
  s.frameworks = 'PDFKit'
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
