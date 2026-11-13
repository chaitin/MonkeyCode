Pod::Spec.new do |spec|
  spec.name = 'MonkeyCrashLogs'
  spec.version = '1.0.0'
  spec.summary = 'Local crash archives and system file sharing'
  spec.homepage = 'https://chaitin.com'
  spec.license = { :type => 'MIT' }
  spec.author = { 'MonkeyAI' => 'dev@chaitin.com' }
  spec.platforms = { :ios => '15.1' }
  spec.source = { :path => '.' }
  spec.source_files = '*.{h,m}'
  spec.public_header_files = 'MonkeyCrashLogs.h'
  spec.frameworks = 'MetricKit', 'UIKit'
  spec.libraries = 'z'
  spec.requires_arc = true
  spec.dependency 'React-Core'
  spec.dependency 'MonkeyAppLogs'
  spec.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
