def verify_origin(env):
    origin = env['OEM_SNAPSHOT_ORIGIN']
    if origin not in ('https://monkeyai-skin.app.baizhi.cloud',
                      'https://monkeyai-skin.app.baizhiyun.vip'):
        raise ValueError('快照来源不在允许列表，未发送下载请求')
    return origin
