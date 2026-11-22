/**
 * [INPUT]: 依赖 src/config 与调研文档记录的协议常量。
 * [OUTPUT]: 锁定 OAuth / ACP / 票据参数取值，避免实现漂移。
 * [POS]: 协议常量回归；这些值与服务端登记状态绑定，改动必须有实测依据。
 * [PROTOCOL]: 依据 docs/REMOTE-DEVICE-CONNECT-RESEARCH.md 与 IMPLEMENTATION-NOTES.md。
 */

import {
  BUSINESS_SCOPES,
  MAX_TICKET_MS,
  OAUTH_CLIENT_ID,
  OAUTH_REDIRECT_URI,
  OAUTH_SCOPES,
  REMOTE_ACP_FRAME_BYTES,
  RUNTIME_ACP_PATH,
  RUNTIME_ACP_SUBPROTOCOL,
  RUNTIME_TOKEN_SUBPROTOCOL_PREFIX,
  ticketRenewDelay,
} from '../src/config';

describe('OAuth 客户端标识', () => {
  it('使用服务端唯一登记的移动端 client', () => {
    // 探测结论：monkeyai-app / monkeycode 都返回 client_id 无效
    expect(OAUTH_CLIENT_ID).toBe('monkeyai-mobile');
  });

  it('回调使用已登记的自定义 scheme 与固定路径', () => {
    // 探测结论：monkeyai-mobile://open 返回 400，路径必须 /oauth/callback
    expect(OAUTH_REDIRECT_URI).toBe('monkeyai-mobile://oauth/callback');
  });

  it('自定义 scheme 的 URL 结构：oauth 是 host，/callback 是路径', () => {
    // 关键陷阱：new URL() 对 scheme://a/b 的解析是 host=a、pathname=/b。
    // 深链解析必须按这个结构判断，不能期望 pathname 是 '/oauth/callback'。
    const url = new URL(OAUTH_REDIRECT_URI);
    expect(url.protocol).toBe('monkeyai-mobile:');
    expect(url.host).toBe('oauth');
    expect(url.pathname).toBe('/callback');
    // 拼接完整回调（实测 launch_url 形状）
    const callback = new URL(
      'monkeyai-mobile://oauth/callback?code=EXAMPLECODE_doNotUse_0123456789abcdefghij\u0026state=probe5',
    );
    expect(callback.host).toBe('oauth');
    expect(callback.pathname).toBe('/callback');
    expect(callback.searchParams.get('code')).toBe(
      'EXAMPLECODE_doNotUse_0123456789abcdefghij',
    );
    expect(callback.searchParams.get('state')).toBe('probe5');
  });

  it('申请的 scope 覆盖取票所需且不含设备管理权限', () => {
    expect(OAUTH_SCOPES).toContain('device:connect');
    expect(OAUTH_SCOPES).toContain('session:read');
    expect(OAUTH_SCOPES).toContain('session:control');
    // 控制端不需要发布/绑定本机身份
    expect(OAUTH_SCOPES).not.toContain('device:publish');
    expect(OAUTH_SCOPES).not.toContain('device:bind');
    // 需要 resources:manage 才能读模型目录（_monkeyai/config/get 归它在管）。
    // 注意：如果服务端该账号没批准这个 scope，取票仍会成功（服务端按交集处理），
    // 只是 config/get 会返回 permission_denied，界面显示「没有可用模型」。
    expect(OAUTH_SCOPES).toContain('resources:manage');
  });

  it('scope 全部是服务端 scopes_supported 的子集', () => {
    /*
      服务端 scopes_supported 的快照（人工探测后固化）。

      云电脑能力上线后服务端多了 environment:read / environment:manage，
      桌面端在 apps/runtime/internal/identity/discovery.go 里已经把它们列进
      desktopOAuthScopes，这里同步补上，否则手机端申请 environment:read 会被
      这条断言判成「申请了服务端不支持的权限」。
    */
    const supported = [
      'device:bind',
      'device:connect',
      'device:manage',
      'device:publish',
      'environment:read',
      'environment:manage',
      'files:read',
      'files:write',
      'resources:manage',
      'session:control',
      'session:read',
      'session:report',
    ];
    for (const scope of OAUTH_SCOPES) expect(supported).toContain(scope);
  });

  it('scope 无重复', () => {
    expect(new Set(OAUTH_SCOPES).size).toBe(OAUTH_SCOPES.length);
  });
});

describe('ACP 传输常量', () => {
  it('路径与服务端子协议与实测一致', () => {
    expect(RUNTIME_ACP_PATH).toBe('/acp');
    expect(RUNTIME_ACP_SUBPROTOCOL).toBe('monkeyai.v1');
  });

  it('token 子协议前缀与 Go 一致', () => {
    // internal/httpserver/server.go: TokenSubprotocol = "monkeyai.token."
    expect(RUNTIME_TOKEN_SUBPROTOCOL_PREFIX).toBe('monkeyai.token.');
  });

  it('帧上限与 Go tunnel.FrameLimit 一致', () => {
    expect(REMOTE_ACP_FRAME_BYTES).toBe(1024 * 1024);
  });

  it('子协议数组顺序：业务协议在前', () => {
    const ticket = 'abc';
    const protocols = [
      RUNTIME_ACP_SUBPROTOCOL,
      RUNTIME_TOKEN_SUBPROTOCOL_PREFIX + ticket,
    ];
    expect(protocols[0]).toBe('monkeyai.v1');
    expect(protocols[1]).toBe('monkeyai.token.abc');
  });

  it('http_base 转 ws 时保留路径前缀', () => {
    const httpBase =
      'http://115.159.57.250/api/v1/endpoints/82bd4951-1fee-4689-aed4-6e57de26567a/proxy/';
    const wsUrl = httpBase.replace(/^http/, 'ws') + 'acp';
    expect(wsUrl).toBe(
      'ws://115.159.57.250/api/v1/endpoints/82bd4951-1fee-4689-aed4-6e57de26567a/proxy/acp',
    );
    expect(wsUrl.startsWith('ws://')).toBe(true);
  });

  it('https 的 http_base 转成 wss', () => {
    const httpBase = 'https://work.chaitin.net/api/v1/endpoints/x/proxy/';
    expect(httpBase.replace(/^http/, 'ws')).toMatch(/^wss:\/\//);
  });
});

describe('业务权限全集', () => {
  it('与服务端定义的 5 个业务权限一致', () => {
    expect([...BUSINESS_SCOPES].sort()).toEqual([
      'files:read',
      'files:write',
      'resources:manage',
      'session:control',
      'session:read',
    ]);
  });
});

describe('票据上限', () => {
  it('与文档的 15 分钟一致', () => {
    expect(MAX_TICKET_MS).toBe(900_000);
  });
});

describe('ticketRenewDelay', () => {
  it('短票据按 1/5 提前续期', () => {
    expect(ticketRenewDelay(100_000)).toBe(20_000);
    expect(ticketRenewDelay(50_000)).toBe(10_000);
  });

  it('长票据封顶 90 秒', () => {
    // 899 秒票据：899/5 = 179.8s，超过 90s 上限
    expect(ticketRenewDelay(899_000)).toBe(90_000);
    expect(ticketRenewDelay(MAX_TICKET_MS)).toBe(90_000);
  });

  it('极短票据有 1 秒下限，不会立即轰炸续期', () => {
    expect(ticketRenewDelay(1_000)).toBe(1_000);
    expect(ticketRenewDelay(100)).toBe(1_000);
    expect(ticketRenewDelay(0)).toBe(1_000);
  });

  it('返回整数毫秒', () => {
    for (const remaining of [12_345, 99_999, 500_001]) {
      expect(Number.isInteger(ticketRenewDelay(remaining))).toBe(true);
    }
  });

  it('永远早于票据到期', () => {
    for (const remaining of [2_000, 30_000, 300_000, 899_000]) {
      expect(ticketRenewDelay(remaining)).toBeLessThan(remaining);
    }
  });
});
