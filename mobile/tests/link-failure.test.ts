/**
 * [INPUT]: 依赖 src/lib/link-failure 的两个纯函数。
 * [OUTPUT]: 覆盖「连不上服务器」与「设备不在线」的判定与文案差异。
 * [POS]: 故障提示的回归；两类归错会让用户去修错的那一侧。
 * [PROTOCOL]: 码表来源见 docs/REMOTE-DEVICE-CONNECT-RESEARCH.md §10。
 */

import {
  offlineReadOnlyText,
  remoteDisabledReadOnlyText,
  unknownReadOnlyText,
  classifyLinkFailure,
  linkFailureText,
  shouldRetryConnection,
} from '../src/lib/link-failure';
import { setLocale } from '../src/i18n';
import { installLocales } from '../src/i18n/locales';

// 文案现在来自 i18n；这组断言写的是简中原文，先把语言钉住。
beforeAll(() => {
  installLocales();
});
beforeEach(() => {
  setLocale('zh-CN');
});

describe('classifyLinkFailure', () => {
  it('没有故障时返回 null', () => {
    expect(classifyLinkFailure({ phase: 'ready' })).toBeNull();
    expect(classifyLinkFailure({ phase: 'idle' })).toBeNull();
    expect(classifyLinkFailure({ phase: 'connecting' })).toBeNull();
  });

  it('设备类错误码归 device', () => {
    for (const code of ['device_offline', 'device_revoked', 'upgrade_required']) {
      expect(classifyLinkFailure({ phase: 'failed', errorCode: code })).toBe('device');
    }
  });

  it('网络与服务端类错误码归 server', () => {
    for (const code of ['network_error', 'request_timeout', 'invalid_token']) {
      expect(classifyLinkFailure({ phase: 'failed', errorCode: code })).toBe('server');
    }
  });

  it('错误码优先于连接原因', () => {
    // 拿到明确的设备错误码时，不该被 ACP 的 connect_timeout 覆盖
    expect(
      classifyLinkFailure({
        phase: 'failed',
        errorCode: 'device_offline',
        reason: 'connect_timeout',
      }),
    ).toBe('device');
  });

  it('本机就建不起连接的原因归 server', () => {
    expect(classifyLinkFailure({ phase: 'failed', reason: 'connect_timeout' })).toBe('server');
    expect(classifyLinkFailure({ phase: 'failed', reason: 'invalid_http_base' })).toBe(
      'server',
    );
  });

  it('失败但没有任何线索时归 unknown，不硬下结论', () => {
    // 刚断线时只有 socket 层信息，说「服务器」或「设备」都有一半概率是错的
    expect(classifyLinkFailure({ phase: 'failed' })).toBe('unknown');
  });

  it('socket 关闭归 unknown：两个方向都可能', () => {
    expect(classifyLinkFailure({ phase: 'reconnecting', reason: 'socket_closed_1006' })).toBe(
      'unknown',
    );
    expect(classifyLinkFailure({ phase: 'failed', reason: 'unknown_error' })).toBe('unknown');
  });

  it('unknown 的文案不下结论', () => {
    const text = linkFailureText('unknown');
    expect(text).not.toContain('电脑');
    expect(text).not.toContain('服务器');
    expect(text).toContain('连接已断开');
  });

  it('reconnecting 阶段也参与判定', () => {
    expect(classifyLinkFailure({ phase: 'reconnecting', reason: 'connect_timeout' })).toBe(
      'server',
    );
    expect(classifyLinkFailure({ phase: 'reconnecting' })).toBe('unknown');
  });

  it('设备目录已知离线时压过 socket_closed 的未知', () => {
    // T22：设备掉线时服务端就是用 socket_closed_* 关连接的，
    // 只看 reason 永远停在 unknown，文案永远纠不回来
    expect(
      classifyLinkFailure({
        phase: 'failed',
        reason: 'socket_closed_1006',
        deviceOnline: false,
      }),
    ).toBe('device');
  });

  it('目录已明确关了远程访问也归 device', () => {
    expect(
      classifyLinkFailure({
        phase: 'failed',
        reason: 'socket_closed_1006',
        deviceOnline: false,
        deviceRemoteDisabled: true,
      }),
    ).toBe('device');
    // 电脑开着但拒了这台手机：目录里在线，仍要归 device
    expect(
      classifyLinkFailure({
        phase: 'failed',
        reason: 'socket_closed_1006',
        deviceOnline: true,
        deviceRemoteDisabled: true,
      }),
    ).toBe('device');
  });

  it('目录还没拉到（undefined）时保持 unknown，不把「不知道」当离线', () => {
    expect(
      classifyLinkFailure({
        phase: 'failed',
        reason: 'socket_closed_1006',
        deviceOnline: undefined,
        deviceRemoteDisabled: undefined,
      }),
    ).toBe('unknown');
  });

  it('目录已知在线时不改动 unknown', () => {
    expect(
      classifyLinkFailure({
        phase: 'failed',
        reason: 'socket_closed_1006',
        deviceOnline: true,
      }),
    ).toBe('unknown');
  });
});

describe('linkFailureText', () => {
  it('连不上服务器：让用户查网络或地址', () => {
    expect(linkFailureText('server')).toContain('连不上服务器');
    expect(linkFailureText('server')).toContain('检查网络');
  });

  it('设备不在线：让用户去看那台电脑', () => {
    const text = linkFailureText('device');
    expect(text).toContain('设备不在线');
    expect(text).toContain('电脑');
    expect(text).not.toContain('服务器');
  });

  it('两类文案不能相同', () => {
    expect(linkFailureText('server')).not.toBe(linkFailureText('device'));
  });

  it('设备离线且有缓存：一句话说清「只能看历史」', () => {
    const text = linkFailureText('device', { hasCache: true });
    expect(text).toBe(offlineReadOnlyText());
    expect(text).toContain('离线');
    expect(text).toContain('历史对话');
  });

  it('重试中用进行时措辞', () => {
    expect(linkFailureText('server', { reconnecting: true })).toContain('正在重试');
    expect(linkFailureText('device', { reconnecting: true })).toContain('正在重试');
  });
});

describe('shouldRetryConnection', () => {
  it('本机到服务端的抖动要重试', () => {
    for (const code of ['network_error', 'request_timeout', 'acp_timeout']) {
      expect(shouldRetryConnection(code)).toBe(true);
    }
    expect(shouldRetryConnection(null)).toBe(true);
    expect(shouldRetryConnection(undefined)).toBe(true);
  });

  it('设备离线 / 已撤销 / 不兼容不重试', () => {
    for (const code of [
      'device_offline',
      'device_revoked',
      'remote_access_unsupported',
      'upgrade_required',
    ]) {
      expect(shouldRetryConnection(code)).toBe(false);
    }
  });

  it('登录态与请求本身不合法不重试', () => {
    for (const code of ['invalid_token', 'permission_denied', 'invalid_device_ticket']) {
      expect(shouldRetryConnection(code)).toBe(false);
    }
  });

  it('票据过期要重试：重新取票就能建新连接', () => {
    // 与「设备离线」同属设备侧归因，但结局可恢复，必须区分开
    expect(shouldRetryConnection('connection_expired')).toBe(true);
    expect(classifyLinkFailure({ phase: 'failed', errorCode: 'connection_expired' })).toBe(
      'device',
    );
  });

  it('授权核验暂不可用要重试（服务端侧抖动）', () => {
    expect(shouldRetryConnection('authorization_state_unavailable')).toBe(true);
  });
});

describe('缓存可读时的文案', () => {
  it('归因未知时不能说成设备离线', () => {
    // 缓存加载快于故障归因：这一瞬间 failure 是 null，
    // 套用「设备已离线」会把断网说成设备的问题
    expect(unknownReadOnlyText()).toContain('连接已断开');
    expect(unknownReadOnlyText()).not.toContain('设备已离线');
    expect(linkFailureText('unknown', { hasCache: true })).toBe(
      unknownReadOnlyText(),
    );
  });

  it('确认是设备离线才用那句', () => {
    expect(linkFailureText('device', { hasCache: true })).toBe(
      offlineReadOnlyText(),
    );
    expect(offlineReadOnlyText()).toBe('设备已离线，当前仅能查看历史对话');
  });
});

describe('关闭远程访问', () => {
  it('归到设备侧，而不是服务器或未知', () => {
    // 电脑上把开关关了：设备还在，只是不认这台手机
    expect(
      classifyLinkFailure({ phase: 'failed', errorCode: 'remote_access_disabled' }),
    ).toBe('device');
  });

  it('有缓存时提示只能看历史，与离线同一句式', () => {
    expect(
      linkFailureText('device', { hasCache: true, remoteDisabled: true }),
    ).toBe(remoteDisabledReadOnlyText());
    // 与「设备离线」不是同一句：要用户做的事不同
    expect(remoteDisabledReadOnlyText()).not.toBe(offlineReadOnlyText());
  });

  it('没有缓存时给出两条出路：重新开启或换设备', () => {
    const text = linkFailureText('device', {
      hasCache: false,
      remoteDisabled: true,
    });
    expect(text).toContain('关闭远程访问');
    expect(text).toContain('切换其他设备');
  });

  it('不重试：反复连只会得到同一个拒绝', () => {
    expect(shouldRetryConnection('remote_access_disabled')).toBe(false);
  });
});

/*
  握手被服务端按 HTTP 拒掉：请求已经到服务器，是它拒绝的。
  归到 device 会让用户去开那台电脑；真正要改的是服务器配置（来源白名单 / 端口）。
  重连也不会变好，所以要停表。
*/
describe('握手被拒的归因与重试', () => {
  it('两个握手码都归 server', () => {
    for (const code of ['handshake_rejected', 'handshake_origin_port']) {
      expect(classifyLinkFailure({ phase: 'failed', errorCode: code })).toBe('server');
    }
  });

  it('两个握手码都不重试', () => {
    expect(shouldRetryConnection('handshake_rejected')).toBe(false);
    expect(shouldRetryConnection('handshake_origin_port')).toBe(false);
  });

  it('文案指向服务器而不是设备', () => {
    const text = linkFailureText('server');
    expect(text).toContain('服务器');
    expect(text).not.toContain('电脑');
  });
});
