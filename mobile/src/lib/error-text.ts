/**
 * [INPUT]: 无外部依赖，纯码表。
 * [OUTPUT]: 把控制面与 ACP 的错误码翻成中文提示，以及「是否可重试」的判定。
 * [POS]: 界面上所有错误文案的唯一来源；页面不再各自写一套 if-else 映射。
 * [PROTOCOL]: 码表来自 docs/REMOTE-DEVICE-CONNECT-RESEARCH.md §10。
 *             未知错误码保留原码并给出通用文案，便于用户报障时直接念出来。
 */

export interface ErrorText {
  /** 给用户看的一句话 */
  message: string;
  /** 补充一句「怎么办」；没有建议时为 undefined */
  hint?: string;
  /** 重试是合理的（网络、超时、设备临时离线） */
  retryable: boolean;
}

/**
 * 码表。
 *
 * 按「用户能做什么」分组，不是按来源分组：同一个码在不同页面
 * 显示同一句话，避免用户在两个地方看到两种说法。
 */
const TABLE: Record<string, ErrorText> = {
  /* 网络与超时 */
  network_error: {
    message: '网络不可用',
    hint: '检查一下 Wi-Fi 或流量，然后重试。',
    retryable: true,
  },
  request_timeout: {
    message: '请求超时',
    hint: '网络较慢或设备正忙，稍后重试。',
    retryable: true,
  },
  acp_timeout: {
    message: '设备响应超时',
    hint: '电脑可能正在处理长任务，稍后再试。',
    retryable: true,
  },
  invalid_response: {
    message: '设备返回了无法识别的数据',
    hint: '可能是版本不匹配，确认电脑端已更新。',
    retryable: false,
  },

  /* 登录与凭据 */
  login_cancelled: { message: '已取消登录', retryable: true },
  login_timeout: {
    message: '等待授权超时',
    hint: '重新发起登录，并在浏览器里完成授权。',
    retryable: true,
  },
  account_signed_out: {
    message: '账号已退出',
    hint: '重新登录后继续。',
    retryable: false,
  },
  credentials_unreadable: {
    message: '本机凭据读取失败',
    hint: '重新登录以修复。',
    retryable: false,
  },
  invalid_token: {
    message: '登录已过期',
    hint: '重新登录后继续。',
    retryable: false,
  },

  /* 设备与票据 */
  device_offline: {
    message: '设备已离线',
    hint: '确认电脑开着、MonkeyAI 正在运行，并已开启远程访问。',
    retryable: true,
  },
  device_revoked: {
    message: '这台设备已撤销远程访问',
    hint: '在电脑端重新开启「允许其他设备远程访问」。',
    retryable: false,
  },
  device_connection_limit: {
    message: '同时在线的控制端已达上限',
    hint: '先在别的手机上退出这台设备。',
    retryable: false,
  },
  connection_expired: {
    message: '连接已过期',
    hint: '返回列表后重新进入即可。',
    retryable: true,
  },
  invalid_device_ticket: {
    message: '连接票据无效',
    hint: '重新进入该设备。',
    retryable: true,
  },
  invalid_device_target: { message: '设备标识不合法', retryable: false },
  invalid_device_directory: {
    message: '设备列表返回异常',
    hint: '下拉刷新一次。',
    retryable: true,
  },
  directory_too_large: { message: '设备数量超出上限', retryable: false },
  duplicate_machine_id: { message: '设备列表里出现重复设备', retryable: true },
  directory_changed: {
    message: '设备列表在加载过程中变化了',
    hint: '再刷新一次。',
    retryable: true,
  },
  upgrade_required: {
    message: '电脑端版本过旧',
    hint: '在电脑上更新 MonkeyAI 后重试。',
    retryable: false,
  },
  remote_access_unsupported: {
    message: '这台设备不支持远程访问',
    retryable: false,
  },
  remote_access_unavailable: {
    message: '远程访问暂时不可用',
    hint: '稍后重试，或在电脑端检查网络。',
    retryable: true,
  },
  device_target_changed: {
    message: '连接的目标设备变了',
    hint: '重新进入这个任务。',
    retryable: true,
  },
  authorization_state_unavailable: {
    message: '授权核验暂时不可用',
    hint: '稍后重试。',
    retryable: true,
  },
  access_limit_reached: {
    message: '同时进行的操作过多',
    hint: '等手头的操作结束再试。',
    retryable: true,
  },

  /* 会话 */
  permission_denied: {
    message: '没有权限执行这个操作',
    hint: '账号权限不足，联系管理员或确认用的是同一个账号。',
    retryable: false,
  },
  session_reads_unavailable: { message: '会话读取通道不可用', retryable: true },
  session_read_failed: { message: '会话内容读取失败', retryable: true },
  session_read_too_large: {
    message: '会话内容过大',
    hint: '这条会话的历史超出单次读取上限。',
    retryable: false,
  },
  session_read_busy: {
    message: '会话正在被读取',
    hint: '稍后重试。',
    retryable: true,
  },
  configuration_conflict: {
    message: '配置被其他地方改过了',
    hint: '返回后重新进入，让设置与服务端同步。',
    retryable: true,
  },
  configuration_version_required: {
    message: '缺少配置版本号',
    hint: '这是客户端问题，请更新 App。',
    retryable: false,
  },
  missing_operation_id: {
    message: '操作缺少幂等标识',
    hint: '这是客户端问题，请更新 App。',
    retryable: false,
  },
  missing_execution_id: {
    message: '这一轮已经结束了',
    hint: '刷新一下会话状态再操作。',
    retryable: true,
  },

  /*
    引擎与上游的报错。
    这些码由执行设备在边界归一（runtime `store/display.go` 的 errorPatterns），
    认不出的原文会原样透传——所以码表要覆盖常见的那些，剩下的交给组件显示原文。
  */
  engine_cancelled: {
    message: '这一轮已停止',
    hint: '如果是你点的停止，忽略这条即可；否则重新发送。',
    retryable: true,
  },
  engine_timeout: {
    message: '等待模型响应超时',
    hint: '模型服务响应太慢，重试一次通常就好。',
    retryable: true,
  },
  engine_no_result: {
    message: '这一轮没有产出结果',
    hint: '执行中断了，重新发送一次。',
    retryable: true,
  },
  engine_internal: {
    message: '执行引擎内部出错',
    hint: '重试一次；反复出现请更新电脑端的 MonkeyAI。',
    retryable: true,
  },
  engine_no_response: {
    message: '模型没有响应',
    hint: '稍后重试，或换一个模型。',
    retryable: true,
  },
  session_running: {
    message: '任务正在运行中',
    hint: '等这一轮结束再改这个设置。',
    retryable: true,
  },
  session_missing: {
    message: '这个任务在执行设备上已经不存在',
    hint: '可能是电脑端删掉了它，重新新建一个任务。',
    retryable: false,
  },
  context_overflow: {
    message: '这一轮的内容超出模型上下文上限',
    hint: '压缩一下上文，或把长内容作为附件再发。',
    retryable: false,
  },
  upstream_unauthorized: {
    message: '模型服务拒绝了这次请求（鉴权失败）',
    hint: '到电脑端检查模型配置里的密钥。',
    retryable: false,
  },
  upstream_rate_limited: {
    message: '模型服务限流了',
    hint: '等一两分钟再试。',
    retryable: true,
  },
  upstream_unavailable: {
    message: '模型服务暂时不可用',
    hint: '稍后重试，或换一个模型。',
    retryable: true,
  },
  upstream_rejected: {
    message: '模型服务拒绝了这次请求',
    hint: '重试不会改变结果；检查模型设置，或换一个模型。',
    retryable: false,
  },
  tool_name_rejected: {
    message: '当前模型不接受某个工具的名字',
    hint: '到电脑端关掉相关连接后重试。',
    retryable: false,
  },
  reporting_turn_pending: {
    message: '上一条记录还没写完',
    hint: '稍等几秒再发。',
    retryable: true,
  },
  invalid_cancel_target: {
    message: '要停止的这一轮已不存在',
    hint: '刷新一下会话状态。',
    retryable: true,
  },
  already_resolved: {
    message: '这个问题已经回答过了',
    retryable: false,
  },
  interaction_not_found: {
    message: '待回答的请求已失效',
    hint: '刷新会话。',
    retryable: true,
  },
  interaction_answer_too_large: { message: '回答内容过长', retryable: false },
  remote_upload_required: {
    message: '远程会话需要先上传附件',
    hint: '这个版本还不支持上传，去掉附件再发。',
    retryable: false,
  },
  remote_request_too_large: {
    message: '请求内容过大',
    hint: '减少附件或缩短消息。',
    retryable: false,
  },
  outbound_queue_full: {
    message: '发送队列已满',
    hint: '等这一轮结束再发。',
    retryable: true,
  },
  write_timeout: {
    message: '写入设备超时',
    hint: '等这一轮结束再发。',
    retryable: true,
  },

  /* 文件 */
  file_grant_expired: { message: '文件链接已过期', hint: '重新打开这个文件。', retryable: true },
  file_access_denied: { message: '没有权限读取这个文件', retryable: false },
  file_unavailable: { message: '文件不存在或不可读', retryable: false },
  file_too_large: { message: '文件过大，无法预览', retryable: false },
  invalid_file_grant: { message: '文件授权无效', retryable: true },
  uploads_unavailable: { message: '上传通道不可用', retryable: true },
  upload_busy: { message: '正在上传其他文件', hint: '等当前上传结束。', retryable: true },
  upload_too_large: { message: '文件超出大小上限', retryable: false },
  upload_offset_mismatch: { message: '上传进度与服务端不一致', hint: '重新上传。', retryable: true },
  upload_transfer_failed: { message: '上传中断', hint: '检查网络后重试。', retryable: true },
  /* 以下四个以前没有文案，遇到时只显示一行原始码，用户看不懂 */
  upload_source_unavailable: { message: '读不到这个文件', hint: '重新选择一次。', retryable: true },
  upload_source_changed: { message: '文件在上传时被改动', hint: '重新选择一次。', retryable: true },
  upload_storage_unavailable: { message: '设备拒绝了上传', hint: '换一个网络或稍后重试。', retryable: true },
  upload_not_found: { message: '上传槽位不存在', hint: '重新选择文件。', retryable: true },
  upload_expired: { message: '上传已过期', hint: '重新选择文件。', retryable: true },
  invalid_upload_request: {
    message: '上传参数不对',
    hint: '这是客户端问题，请把这个提示反馈给开发者。',
    retryable: false,
  },
  invalid_upload_response: {
    message: '设备返回的上传回执无法识别',
    hint: '重试一次；仍失败请反馈给开发者。',
    retryable: true,
  },
};

/**
 * 查错误文案。
 *
 * 未知码不丢信息：message 带上原始码，用户报障时能直接念出来。
 */
export function describeErrorCode(
  code: string | null | undefined,
  fallback = '出了点问题',
): ErrorText {
  if (!code) return { message: fallback, retryable: true };
  const hit = TABLE[code];
  if (hit) return hit;
  return {
    message: `${fallback}（${code}）`,
    hint: '如果反复出现，把括号里的错误码告诉技术支持。',
    retryable: true,
  };
}

/** 只要一句话时用这个。 */
export function errorTextOf(
  code: string | null | undefined,
  fallback?: string,
): string {
  const described = describeErrorCode(code, fallback);
  return described.hint ? `${described.message}。${described.hint}` : described.message;
}

/** 重试是否有意义。 */
export function isRetryable(code: string | null | undefined): boolean {
  return describeErrorCode(code).retryable;
}

/** 码表里已有的全部错误码；测试与文档用。 */
export function knownErrorCodes(): string[] {
  return Object.keys(TABLE).sort();
}
