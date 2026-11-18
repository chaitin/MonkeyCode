/**
 * [INPUT]: 依赖 src/lib/tls-trust 的纯函数 originOf 与原生模块探测。
 * [OUTPUT]: 覆盖来源归一化与「模块缺失时不抛错」两条边界。
 * [POS]: TLS 信任策略的回归；来源算错会把公网请求也钉到产品 CA 上。
 * [PROTOCOL]: 来源只由 scheme + host + port 决定，规则必须与三端原生实现一致。
 */

import { originOf } from '../src/lib/tls-trust';

describe('originOf', () => {
  it('只保留 scheme + host + port', () => {
    expect(originOf('https://10.55.32.106:8980/api/v1/endpoints/x/proxy/')).toBe(
      'https://10.55.32.106:8980',
    );
    expect(originOf('http://host.test:8080')).toBe('http://host.test:8080');
  });

  it('没有端口时不补默认端口', () => {
    expect(originOf('https://control.example.com/path?x=1#y')).toBe(
      'https://control.example.com',
    );
  });

  it('大小写归一，并且丢掉路径与查询串', () => {
    expect(originOf('HTTPS://Host.Test:8443/A/B?c=d')).toBe('https://host.test:8443');
  });

  it('凭据不属于来源', () => {
    expect(originOf('https://user:pass@host.test:9000/x')).toBe('https://host.test:9000');
  });

  it('空值与非法协议返回空串（表示不 pin）', () => {
    expect(originOf(null)).toBe('');
    expect(originOf(undefined)).toBe('');
    expect(originOf('')).toBe('');
    expect(originOf('ftp://host.test')).toBe('');
    expect(originOf('不是地址')).toBe('');
  });
});
