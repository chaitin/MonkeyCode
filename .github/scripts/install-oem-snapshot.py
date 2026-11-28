"""仅在平台于所选分支或 tag 手动派发时安装静态 OEM 素材；不在 Git 工作树创建提交。"""
import base64
import hashlib
import hmac
import io
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
import time
from urllib import request, parse
import zipfile


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError('不允许重定向快照下载')


MAX_BYTES = 24 * 1024 * 1024
ASSETS = {'icon-1024.png','icon-background.png','icon-foreground.png','desktop.png','mobile.png','wordmark.png','brand.json'}


def install(data, profile, root):
    if not re.fullmatch(r'p-[0-9a-f]{24}', profile):
        raise ValueError('方案标识不符合要求')
    dest = root / 'oem' / profile
    if dest.parent.is_symlink() or os.path.lexists(dest):
        raise ValueError('拒绝覆盖已有方案')
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp, zipfile.ZipFile(io.BytesIO(data)) as z:
        stage = Path(tmp) / 'profile'
        stage.mkdir()
        total = 0
        for entry in z.infolist():
            prefix = 'oem/' + profile + '/'
            if not entry.filename.startswith(prefix):
                raise ValueError('ZIP 路径不属于此方案')
            name = entry.filename[len(prefix):]
            if name not in ASSETS and not re.fullmatch(r'strings/[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*[.]json', name):
                raise ValueError('不支持的素材路径')
            total += entry.file_size
            if total > MAX_BYTES or entry.compress_type != zipfile.ZIP_STORED:
                raise ValueError('ZIP 超过上限或格式不匹配')
            target = stage / name
            target.parent.mkdir(exist_ok=True)
            with z.open(entry) as src, target.open('xb') as out:
                shutil.copyfileobj(src, out)
        brand = json.loads((stage / 'brand.json').read_bytes())
        if brand.get('schema') != 2 or brand.get('id') != profile:
            raise ValueError('brand.json 与任务不匹配')
        stage.rename(dest)


def main():
    env = os.environ
    job = env['OEM_JOB_ID']
    if env['GITHUB_EVENT_NAME'] != 'workflow_dispatch' or env['GITHUB_REF_TYPE'] not in ('tag','branch') or not re.fullmatch(r'b-[0-9a-f]{24}', job):
        raise ValueError('必须在所选分支或 tag 上手动触发，并提供有效任务号')
    path = '/openapi/v1/oem-snapshots/' + job + '/profile.zip'
    from snapshot_source import verify_origin
    key = base64.b64decode(env['OEM_SNAPSHOT_KEY'], validate=True)
    if len(key) != 32:
        raise ValueError('无效的下载密钥')
    origin = verify_origin(env)
    host = parse.urlsplit(origin)
    if host.scheme != 'https' or not host.hostname or host.username or host.password or host.path or host.query or host.fragment or env['OEM_PROFILE_URL'] != origin + path:
        raise ValueError('下载地址与受信任的平台地址不匹配')
    ts = str(int(time.time()))
    signature = hmac.new(key, ('GET\n' + path + '\n' + ts).encode(), hashlib.sha256).hexdigest()
    req = request.Request(origin + path, headers={'X-OEM-Timestamp':ts,'X-OEM-Signature':signature})
    with request.build_opener(NoRedirect()).open(req,timeout=60) as resp:
        data = resp.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError('快照文件过大')
    install(data,env['MONKEYAI_OEM_PROFILE'],Path(env['GITHUB_WORKSPACE']))


if __name__ == '__main__':
    main()
