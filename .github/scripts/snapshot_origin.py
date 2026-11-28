import hashlib
import hmac


def verify_origin(env, key):
    origin = env['OEM_SNAPSHOT_ORIGIN']
    if origin not in ('https://monkeyai-skin.app.baizhi.cloud',
                      'https://monkeyai-skin.app.baizhiyun.vip'):
        raise ValueError('快照来源不在允许列表，未发送下载请求')
    fields = [origin, env['OEM_JOB_ID'], env['MONKEYAI_OEM_PROFILE'],
              env['GITHUB_REF_NAME'], env['OEM_SOURCE_SHA'], env['OEM_ZIP_SHA256']]
    message = '\n'.join(['OEM-DISPATCH-V1'] + fields).encode()
    expected = hmac.new(key, message, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, env['OEM_DISPATCH_SIGNATURE']):
        raise ValueError('定制平台派发签名无效，未发送下载请求')
    return origin
