Pod::Spec.new do |spec|
  spec.name = 'MonkeyDeviceInfo'
  spec.version = '1.0.0'
  spec.summary = 'Read-only iOS client system and device identity'
  spec.homepage = 'https://chaitin.com'
  spec.license = { :type => 'MIT' }
  spec.author = { 'MonkeyAI' => 'dev@chaitin.com' }
  spec.platforms = { :ios => '15.1' }
  spec.source = { :path => '.' }
  spec.source_files = '*.m'
  spec.dependency 'React-Core'
end
