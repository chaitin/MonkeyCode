Pod::Spec.new do |spec|
  spec.name = 'MonkeyTls'
  spec.version = '1.0.0'
  spec.summary = 'Pin the product CA for the configured server origin'
  spec.homepage = 'https://chaitin.com'
  spec.license = { :type => 'MIT' }
  spec.author = { 'MonkeyAI' => 'dev@chaitin.com' }
  spec.platforms = { :ios => '15.1' }
  spec.source = { :path => '.' }
  spec.source_files = '*.{mm,h}'
  # Swift pod（MonkeyFileTransfer）依赖本 pod；静态库下必须显式提供 module map，
  # 否则 CocoaPods 会拒绝把两者放在一起编译。
  spec.module_map = 'MonkeyTls.modulemap'
  # 产品 CA 随包分发；MonkeyTlsTrust 从 mainBundle 读它，不能放在 pod bundle 里，
  # 否则运行时还要多找一层路径。
  spec.resources = 'product_ca.pem'
  spec.dependency 'React-Core'
  # 链接 Security 框架做 SecTrust 评估
  spec.frameworks = 'Security', 'Foundation'
end
