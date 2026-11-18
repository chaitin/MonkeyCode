Pod::Spec.new do |spec|
  spec.name = 'MonkeyTls'
  spec.version = '1.0.0'
  spec.summary = 'Pin the product CA for the configured server origin'
  spec.homepage = 'https://chaitin.com'
  spec.license = { :type => 'MIT' }
  spec.author = { 'MonkeyAI' => 'dev@chaitin.com' }
  spec.platforms = { :ios => '15.1' }
  spec.source = { :path => '.' }
  spec.source_files = '*.mm'
  # 产品 CA 随包分发；MonkeyTlsTrust 从 mainBundle 读它，不能放在 pod bundle 里，
  # 否则运行时还要多找一层路径。
  spec.resources = 'product_ca.pem'
  spec.dependency 'React-Core'
  # 链接 Security 框架做 SecTrust 评估
  spec.frameworks = 'Security', 'Foundation'
end
