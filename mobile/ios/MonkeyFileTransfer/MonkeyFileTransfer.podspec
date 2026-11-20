Pod::Spec.new do |spec|
  spec.name         = 'MonkeyFileTransfer'
  spec.version      = '1.0.0'
  spec.summary      = '系统文件选择、SHA-256 与分块上传（iOS）'
  spec.description  = <<-DESC
    附件链路的 iOS 原生实现：UIDocumentPicker 选文件、CryptoKit 流式算摘要、
    URLSession 分块 PUT 并回报进度。接口形状与 Android / 鸿蒙两侧一致。
  DESC
  spec.homepage     = 'https://chaitin.com'
  spec.license      = { :type => 'MIT' }
  spec.author       = { 'MonkeyAI' => 'dev@chaitin.com' }
  spec.platforms    = { :ios => '15.1' }
  # 本地 pod：不发布，源码就在当前目录
  spec.source       = { :path => '.' }
  spec.source_files = '*.{swift,h,m}'
  spec.swift_version = '5.0'

  # RCTEventEmitter / RCTPromiseResolveBlock 都在 React-Core 里
  spec.dependency 'React-Core'
  # 下载 / 上传复用同一个产品 CA 与受信来源集合
  spec.dependency 'MonkeyTls'
end
