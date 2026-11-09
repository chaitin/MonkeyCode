Pod::Spec.new do |spec|
  spec.name         = 'MonkeyQrScanner'
  spec.version      = '1.0.0'
  spec.summary      = '二维码扫描（iOS）'
  spec.description  = <<-DESC
    扫码配对的 iOS 原生实现：AVFoundation 采集 + Vision 识别，
    返回二维码原始字符串。接口形状与 Android / 鸿蒙两侧一致。
  DESC
  spec.homepage     = 'https://chaitin.com'
  spec.license      = { :type => 'MIT' }
  spec.author       = { 'MonkeyAI' => 'dev@chaitin.com' }
  spec.platforms    = { :ios => '15.1' }
  # 本地 pod：不发布，源码就在当前目录
  spec.source       = { :path => '.' }
  spec.source_files = '*.{swift,h,m}'
  spec.swift_version = '5.0'

  # RCTPromiseResolveBlock 等都在 React-Core 里
  spec.dependency 'React-Core'
end
