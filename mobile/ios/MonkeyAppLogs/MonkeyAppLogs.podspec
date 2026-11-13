Pod::Spec.new do |spec|
  spec.name = 'MonkeyAppLogs'
  spec.version = '1.0.0'
  spec.summary = 'Realtime local app logs with zip export'
  spec.homepage = 'https://chaitin.com'
  spec.license = { :type => 'MIT' }
  spec.author = { 'MonkeyAI' => 'dev@chaitin.com' }
  spec.platforms = { :ios => '15.1' }
  spec.source = { :path => '.' }
  spec.source_files = '*.{h,m}'
  spec.public_header_files = 'MonkeyAppLogs.h'
  spec.frameworks = 'UIKit', 'Network'
  spec.libraries = 'z'
  spec.requires_arc = true
  spec.dependency 'React-Core'
  spec.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
