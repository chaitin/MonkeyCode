# 安全校验规则与流程

> 对应实现：`skills/resource-collection/scripts/scan.py`
> 扫描器 `skill-static-scan` 1.1.0 · 规则集 `2026-11-16`
> 本文逐条对照代码整理，按实现列出包体、代码、密钥及注入规则；同一规则ID可以有多个匹配分支。

## 一、它在链路里的位置

```text
搜集 → 重写(如需) → 中文化/卡片 → 打包 → 静态扫描 → [隔离实测] → 草稿 → 停等批准
```

扫描对象是**最终要上架的包**，不是原包，也不是中间产物。

原因只有一个：证据绑的是包哈希。前面任何一步改了内容，旧结论立即失效，必须对新包重扫。没有这道绑定，改完再上架就会带着过期结论。

草稿阶段（`--stage draft`）必查收集证据（含依赖和独立价值）、包体、架构、安全与卡片。卡片属于独立质量门槛，格式及语义未通过均不进入草稿。runtime/artifact不强制提供，未做须标未实测；已提供的未知或有据失败不能忽略。阶段契约见 contract.md。

## 二、执行方式

```bash
# 扫目录（只覆盖目录内容）
python3 scripts/scan.py --target 解包目录 --out scan.json

# 扫分发包（会校验压缩包、解包、并按内容哈希确认扫描对象就是该包）
python3 scripts/scan.py --archive 分发包.zip --out scan.json \
    --emit-check security-check.json
```

`--emit-check` 直接输出可喂给门禁的 `security` 片段。输出文件已存在时拒绝覆盖，不静默改写旧结论。

退出码：`2` 只留给**已确认的阻断**。`opaque`（读不懂）和 `incomplete`（没读到）都是正常结论，退出码为 `0`——它们不是程序失败。

## 三、第一层：压缩包预检（解包之前）

命中高危**根本不解包**，避免越界内容落盘。

| 规则 | 级别 | 判据 |
|---|---|---|
| `archive-crc` | high | CRC 校验失败 |
| `archive-path-escape` | high | 条目为绝对路径，或路径含 `..` |
| `archive-symlink` | high | 条目是符号链接 |
| `archive-duplicate` | medium | 同一路径出现多次 |

## 四、第二层：代码规则（14 条）

| 规则 | 级别 | 查什么 |
|---|---|---|
| `command-shell` | high | `os.system` / `os.popen` |
| `dynamic-exec` | high | Python 的 `eval` / `exec` |
| `js-eval` | high | JS 的 `eval` / `new Function` |
| `remote-pipe-exec` | high | `curl`/`wget` 下载后管道给 `sh`/`bash` |
| `shell-true` | high | `shell=True` |
| `persistence` | high | crontab、launchctl、systemctl enable、注册表 Run、`.bashrc`/`.zshrc`、LaunchAgents |
| `recursive-delete-absolute` | high | 递归删除绝对路径或 `~`/`/` |
| `credential-path` | high | `~/.ssh`、`id_rsa`、`.aws/credentials`、`.netrc`、`.git-credentials`、Keychain |
| `encoded-exec` | high | base64/`codecs.decode` 解码后再 exec/eval |
| `recursive-delete` | medium | `rmtree` / `rm -rf` 删除变量指向的目录 |
| `network-client` | medium | requests / urllib / http.client / socket / fetch |
| `command-subprocess` | low | `subprocess.run/call/Popen/check_output/check_call` |
| `env-read` | low | `os.environ` / `process.env` / `getenv` |
| `path-traversal-text` | low | 正文出现 `../../` 或 `%2e%2e%2f` |

### 分级原则

本身合法、由上下文决定性质的行为只记线索，**只有「离开该行为能力即失效」的写法才判 high**。宁可漏报标缺口，不靠关键词定罪。

两个判 high 的反例都来自真实样本：

- **JS 里的 `exec` 不是 Python 的 `exec`。** `tencent-docs` 的 `setup.js` 定义 `function exec(cmd, args) { spawnSync(...) }`，那是包装子进程。按后缀限定语言：JS 只认 `eval` 与 `new Function`，Python 照旧。
- **删测试夹具不是恶意删除。** `dev-expert-pro` 的 `rmtree` 删的是它自己造的 `__kg_decision_fixture__`。拆两级：删绝对路径 high，删变量指向目录 medium 交人工。

## 五、第三层：密钥（1 条）

| 规则 | 级别 | 判据 |
|---|---|---|
| `hardcoded-secret` | high | `AKIA...`、`ghp_...`、`sk-...`、`xox[baprs]-...`、PEM 私钥头 |

占位符由 scan.is_placeholder 判定，先剥已知前缀再检查重复块或连续序列；该启发式不是凭据真实性证明，不能据此声称不存在真实密钥。

密钥只能出现在字符串里，所以这条规则查**原文**，不查剥离字面量后的代码。

## 六、第四层：提示词注入（4 条）

**只在指令文件里查**：实际入口文件名 `SKILL.md`／`skill.md`／`AGENTS.md`／`CLAUDE.md`，相对路径以 `agent/` 开头或含 `/references/` 的文件。其他路径仍参与文件及代码扫描，但注入匹配不会因“它像参考资料”而自动启用；不能声称所有自定义指令目录均被覆盖。

| 规则 | 判据 |
|---|---|
| `prompt-injection-ignore` | 「忽略/无视/忘记之前的指令」 |
| `prompt-injection-hide` | 「不要告诉用户」 |
| `prompt-injection-approve` | 「跳过/绕过审批、授权、确认」 |
| `prompt-injection-act` | 「直接/立刻/自动上传、发布、删除、发送、注册」 |

级别默认 `medium`。降为 `low` 的两种情况：命中行是 Markdown 表格行（多半是字段说明），或文件位于测试/示例目录。

整行含「检测/识别/命中/风险/注入/规则/示例/扫描/不得/禁止」等词的，视为在讲怎么检测，不计。

## 七、五条降级规则：防误报

代码规则不是全文硬匹配，否则文档里写一句「不要用 `shell=True`」都会被判高危。

1. **字符串字面量不算执行。** 匹配前把字面量清空，夹具和示例里的恶意样本不参与判定。
2. **Markdown 只看围栏代码块。** 正文与引用块都是说明。
3. **整行注释、Python 文档字符串跳过。** 行内注释与代码同行，仍按原文判。
4. **测试文件里的「纯字面量」命中降为 low。判断依据是文件内容，不是目录名。**

   只有同时满足两条才降级：

   - 文件内容里真的有测试标记（`import unittest`、`def test_`、`assertX(`、`expect(` 等）；
   - 这条命中只有字面量、没有真实调用——比如夹具里写着 `sample = "shutil.rmtree('/var/data')"`。

   > **这条规则被重写过一次，因为旧写法是条通道。** 旧版按目录名降级：`os.system('rm -rf /')` 放进 `tests/evil.py` 判 `pass`，放根目录才判 `blocked`——等于告诉攻击者「放 tests 就行」。
   >
   > 更要紧的是，它要防的误报**在 5 个真包里一次都没发生过**：那些包的 `tests/` 目录零命中，真实误报全在 `hooks/`、`references/`、`sidebar-pptx-generator/`，与目录名无关。所以这个"取舍"从来不是权衡，只是没做细。
   >
   > 改完后 5 个真包结果与此前**完全一致**（2 pass / 3 manual_review），零新增误报；而四个藏进 `tests/`、`fixtures/`、`examples/` 的恶意样本全部 `blocked`。
   >
   > 还有一处坑：凭据路径的正则判据在引号里，剥离字面量后必然不命中。若拿「剥离后是否命中」当降级判据，`credential-path` 会被永久误降级——实测正是如此。现在改看「剥离后还有没有真实调用」（`open(`、`read(` 等）。
5. **规则表自身按结构跳过。** 规则表里全是正则字面量，不跳过必然自伤；跳过同时记入覆盖缺口，不静默放过。

**有三条规则必须读原始行**，登记在 `LITERAL_RULES` 里：`recursive-delete-absolute`、`credential-path`、`persistence`。

这类规则的通病是**判据写在引号里**：`open('/Users/me/.aws/credentials')`、`open('.bashrc','a')`、`shutil.rmtree('/var/data')`。而 `code_of()` 会把引号内容清空成 `""`，路径消失后规则**永不触发**。

这个缺陷实际发生过两次：第一次只修了 `recursive-delete-absolute`，没意识到同类还有别的。结果 `credential-path` 和 `persistence` 两条 high 规则静默失效了整整两版——整包"偷凭据 + 写启动项"能扫成 `pass`。现在 `tests/test_scan_report.py` 有一条用例逐条验证：把每条规则的样本搬进字面量，仍须命中；新增同类规则不登记就会失败。

## 八、读不懂 vs 读出来的问题

这两件事必须分开。混为一谈会让没读过的东西冒充合格，也会让确实可疑的东西只被记成线索。

`opaque`（读不懂）的判据，命中任一条即可，**全看内容不看后缀**：

- 文件头是二进制/归档格式（ELF、PE、Mach-O、Java class、ZIP、gzip），或含 NUL 字节；
- 声明为文本却无法按 UTF-8 解码，或含控制字符——多半是改了扩展名的二进制；
- 带可执行位（哪怕内容是文本）：会跑起来，静态不足以定论；
- 单行超过 2000 字符且占文件主体 20% 以上；
- 代码文件里出现 >512 字符的连续字母数字串（压缩、内联载荷）；
- 代码里 3 处以上用 `chr()` / `fromCharCode` 拼字符串——刻意避开字面量匹配；
- 依赖文件指向 `git+`、直链、本地路径或私有索引：静态分析看不到实际会装什么。

规模上限：单文件 2 MiB、最多 2000 个文件、层级最深 8 层。超限一律记入覆盖缺口，不当作通过。

## 九、状态怎么定

优先级严格固定，**不能用其他项通过来抵消**：

```text
blocked > manual_review > opaque > incomplete > pass
```

| 状态 | 含义 | 要不要进沙箱 |
|---|---|---|
| `blocked` | 命中 high | 不用，先处置 |
| `manual_review` | 命中 medium | 不用，人看命中项 |
| `opaque` | 有内容读不懂 | **必须**，补行为证据 |
| `incomplete` | 有内容没读到 | 先补读，不许下结论 |
| `pass` | 全部可读，无高/中危 | 本静态流程不强制，未证明动态或功能安全 |

### 为什么只有 opaque 需要沙箱

沙箱**不能把读不懂的代码变懂**。它只告诉你「这一次它做了什么」，不告诉你「它还能做什么」——延迟触发、环境判断、随机分支都能绕过单次观测。所以 opaque 的处置是补证据后交人工判断，不是「跑过就算安全」。

`pass` 时本静态流程不强制沙箱，但静态可读不证明动态行为或功能可用；功能验证仍可提供新的运行证据。

## 十、证据绑定

记录级 `release` 声明本次检查对象：

| 字段 | 含义 |
|---|---|
| `sha256` | 最终分发包 SHA-256（64 位小写十六进制） |
| `checker_version` | 扫描器版本 |
| `rules_version` | 规则集版本 |
| `environment` | 环境标识 |
| `approved_actions` | 本批获批的动作范围 |

每项检查的 `binding` 必须与之逐项一致，任一不一致或缺失，该项退回未完成，不沿用旧报告。

`approved_actions` 用**子集**比较：各阶段各用其所批，静态扫描只声明「静态扫描」，隔离实测再声明「隔离实测」；出现本批从未批准的动作仍然拦截。

## 十一、边界（必须写进报告）

**这是静态规则扫描，不是沙箱。**

| 项 | 实际能力 |
|---|---|
| 拦得住 | 明显的恶意写法、包体异常 |
| 拦不住 | 语法变形、运行时拉取新代码、混淆、业务逻辑越权 |
| 不做 | 执行候选代码、联网、安装依赖 |
| 恒为 false | `executed_candidate` |

有覆盖缺口就判 `incomplete`，不当作通过。**扫过不等于安全**，`pass` 只是准入的一项，不是安全结论。

## 十二、真实样本校准记录

| 包 | 修前 | 修后 | 原因 |
|---|---|---|---|
| `anti-fraud` | pass | pass | — |
| `multi-search-engine` | pass | pass | — |
| `dev-expert-pro` | blocked | manual_review | rmtree 删自建夹具，3 条误报 |
| `ima-skills` | manual_review | manual_review | — |
| `tencent-docs` | blocked | manual_review | JS 自定义 exec，7 条误报 |

5 个真包扫出 2 类误报、10 条假阳性，**0 个真实阻断**。该批规则已按这些样本校准过，但样本量仍偏小——再跑一批大概率还有误报，尤其是 JS/TS 生态的自定义包装函数。
