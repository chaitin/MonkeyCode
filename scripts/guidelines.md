# scripts/

> L2 | 父级: [guidelines.md](../guidelines.md)

发行默认严格签名；显式 `--unsigned` 仅豁免签名公证，剥离凭据并禁用自动签名，仍执行版本、来源、更新地址与产物门禁。
CLI 的未签名模式支持所有平台；desktop workflow 仅 macOS 启用。mac-x64 的资源 smoke 使用 x64 Node 选择目标 binaries，并用独立 x64 Electron 经 Rosetta 执行；构建输入清理仍只清理目标架构目录。

成员清单：

- `mobile-artifacts.mjs`：Android 按统一版本和 Gradle release 元数据校验 APK，iOS 按调用方从 archive 读出的 `CFBundleShortVersionString` 校验 IPA / 未签名 archive；归档到 `mobile/dist/updates/<platform>/arm64` 并生成 SHA256 清单，重复归档先清旧产物。
- `mobile-release-info.mjs`：读取 tag 内独立手机日志并严格转换 string[]；空文件表示无手机变更，转换为 []，模板/空条目仍拒绝。通过 SDK aapt/apksigner 校验正式 APK，生成 WebDAV `.mobile-release-info/` 候选，Markdown 与 APK 均绑定摘要。
- `publish-mobile-release.mjs`、`mobile-oss.mjs`：人工同步与平台标注/撤回；changelog 只认 CI 产物，不提供人工编辑命令。sync 读取 WebDAV tag 候选并验证真实 APK；从 WebDAV 下载的 APK 与鸿蒙 App Pack 缓存在 `.cache/release-packages/`（`MONKEYAI_RELEASE_CACHE_DIR` 改位置、`MONKEYAI_RELEASE_CACHE=0` 关闭），以文件名为键、以候选快照或 `SHA256SUMS` 的摘要为准，摘要不符即丢弃重下，下载先写 `.part` 再改名；命中只省下载，签名校验、清单核对与 OSS 回读校验照旧。各 tag 的 published.json 只存平台标记、iOS 渠道链接与鸿蒙应用市场链接（不含 changelog），版本表由 tag 目录、候选和标记重建；OSS 仅 APK、三个公共快照和私有锁，不读写 versions/*.json，也不需要 oss:ListObjects。iOS 链接按 --ios-channel（app-store/testflight）从 OTA_IOS_APP_STORE_URL / OTA_IOS_TESTFLIGHT_URL 取，bundleId 固定；鸿蒙内测每版链接不同，由 --add harmonyos 同一条命令的 --download-url 给出并写进发布标记，重建沿用，缺链接拒绝标注。同步最新版本时在快照之后额外覆盖 `apk/MonkeyAI-latest.apk` 固定下载别名（no-cache、可覆盖、匿名校验，客户端协议不引用，重跑旧 tag 不降级）。默认同步不发布、带版本 APK 不覆盖；CLI --published-platforms 不变，不扫描本机凭据。发布锁 409 时读租约，到期或内容读不出就删锁接管，未到期才报占用，避免一次中断永久锁死发布。OSS 错误信息带操作与对象路径。`--appgallery` 在取得 OSS 锁之前按 `release/<tag>/ohos/arm64/SHA256SUMS-ohos-arm64.txt` 挑正式签名 `.app`、核对摘要后交给应用市场，失败即中止整个 sync；`--dry-run` 只提示不上传。所有长传输（下载 APK、上传 OSS、匿名回读校验、鸿蒙 App Pack 往返）经 progress.mjs 在 stderr 打进度，`--no-progress` 关闭。
- `harmonyos-appgallery.mjs`：AGC Connect API 的三步上传（取上传地址 → PUT → **`PUT /api/publish/v3/app-package-info` 用 `{fileName, objectId}` 登记**，响应 `packageId` 回传），支持两种服务器鉴权：服务账号（`AGC_SERVICE_ACCOUNT` 给 JSON/base64/文件路径，用 `private_key` 签 PS256 JWT 直接当 Bearer，不调 token 接口、不发 client_id 头，一小时有效并进程内复用）与 API 客户端（`AGC_CLIENT_ID` + `AGC_CLIENT_SECRET` 换 access_token）。平台令牌只发往 connect-api，文件 PUT 仅带 AGC 返回的签名头；`.app` 之外、未签名、超过 4 GB 或空的包在发请求前拒绝；失败时错误消息带请求行（完整 URL 与 query）、Authorization 形态（前缀、JWT 段数、字符数、指纹）、状态码、ret.code 与 AGC（或对象存储）响应原文，原文截断到 4000 字符并抹掉 access_token、Bearer 令牌、OBS 签名参数与 Set-Cookie；响应体为空时显式标出并附 server / x-request-id 等关键响应头，用于判断是不是被中间层拦下；请求正文（含 client_secret）与令牌原文从不回显，`AGC_DEBUG=1` 可在请求发出前打印同样的请求行。
- `harmonyos-appgallery.test.mjs`：真实 HTTP 替身验证三步顺序、请求头隔离、大小与 sha256 透传、登记内容，以及鉴权失败、ret.code 非零、上传 4xx 时不登记、错误不含凭据；服务账号侧用真实 RSA 密钥对验签 JWT 的 kid/iss/aud/exp 与 PS256 签名，并断言这条路不调 token 接口、不发 client_id 头，凭证的 JSON/base64/文件三种给法与缺字段报错也在内。
- `progress.mjs`：字节进度条；终端就地刷新（`\r` + `\x1b[K`）而非终端按秒整行，累计值单调、未知总量退化成空实现，只写 stderr 不干扰机器可读的 stdout。
- `progress.test.mjs`：验证字节/速率/时长格式、节流、幂等与单调更新、失败不打印假的完成百分比。
- `env-file.mjs`：发布脚本的本地配置入口，先读进程环境变量，再用 `$cwd/.env` 补缺失键；支持注释、`export`、单/双引号与行尾注释，不做变量插值；格式错误直接失败，错误信息不含值；`.env` 由根 `.gitignore` 排除，不读取其他认证文件。
- `mobile-webdav-state.mjs`：按规范化公开根的 SHA256 隔离单份 `.mobile-release-state/<scope>.json`，保存 publicBase/updatedAt/versions；原始候选保持不可变。所有命令需 WebDAV，读写限 32 MiB；新文件 If-None-Match:*、已有文件强 ETag/If-Match，写后读回校验。OSS 共享锁内先保存 WebDAV，再更新快照，冲突/读取失败不降级空状态；中断重跑。OSS 已发布而 WebDAV 状态缺失时拒绝写入，迁移需受控进行，禁止用五版公开日志还原完整历史。
- 平台快照含 platform/updatedAt/latest/versions，无 recentVersions 或详情 platforms；latest 为最高版 {version,versionCode} 或 null。WebDAV 完整状态先过滤本平台发布，再数值降序取五版，不删除完整历史。快照预检 ≤4 MiB、匿名校验，三平台不保证原子同步；OSS 旧归档/索引不读写、不自动删除。生成快照时按 tag 从 CI 候选读 changelog 并互校 sha256，状态文件另做服务器 ETag 条件更新。
- platformRelease 对所有平台统一合并跳版日志：完整归档中「上一平台发布版 < 版本 ≤ 本次平台发布版」的原始条目按数值版本升序串接，跳版条目在本版日志之前；首次发布汇总此前归档，无后续发布的日志不倒灌。先按完整历史分段合并，再截取最近五版。只生成公开投影，不修改私有原始日志或擅自去重；重复生成幂等，勘误、补标、撤回自动重算区间。
- `mobile-release-info.test.mjs`、`mobile-webdav-state.test.mjs`、`publish-mobile-release.test.mjs`、`progress.test.mjs`、`harmonyos-appgallery.test.mjs`：移动日志、真实工具输出解析、WebDAV ETag/条件请求、发布顺序、平台状态、幂等编辑、iOS 渠道与 TestFlight 链接、dry-run 与锁边界、应用市场上传顺序与进度条；纳入 test:mobile-ota。
- `mobile-build.test.mjs`：测试 APK 归档、版本拒绝、main/tag 与手动触发、Android 的 Linux x64 容器和持久缓存、iOS 的 macOS ARM64 构建机、桌面 macOS 两个目标的串行依赖、ohos 对桌面失败的放行及上传凭据作用域；`pnpm test:build` 同时运行 WebDAV 回归。
- `artifact-webdav.mjs`：支持 Android 与 iOS 的 `mobile/dist` 来源、桌面端各自的 `dist`，以及可选 `ARTIFACTS_WEBDAV_PREFIX` 安全路径前缀；支持 runtime 发布器通过 `webdavRequest` 校验 HTTP 200 响应流。`--oem-profile` 把 `oem/<profile>` 原样上传到 `<前缀>/.oem-profile/`，要求目录名与 brand.json 的 id 一致、前缀必填，brand.json 最后写作为完整标志；未配置 `ARTIFACTS_WEBDAV` 时直接失败，不回退 GitHub artifact。PR/main 构建不覆盖 tag 发行目录。
- `package-runtime.mjs`：--arch 选择 Linux x64/arm64，默认 x64；单文件内嵌引擎、设计文件及两者许可，在私有暂存目录编译并校验，再替换目标平台输出；正式构建先校验下载根和签名密钥，再检查锁定引擎与发行门禁；默认开发构建遇到同架构签名频道即停止，可用 --out 另选目录。只保留本次版本，构建失败保留原输出，私钥不进入子进程。
- `runtime-release.mjs`：统一 x64/arm64 目标映射、发行路径和 ELF 架构校验；提供开发输出目录的签名频道检查，签名与 release.json 均随平台目录隔离；暂存输出完整后替换本地平台目录，不删除其他平台和远端历史版本。
- `runtime-release.test.mjs`：验证两种架构的版本产物、单公钥验签、架构错配拒绝、本地旧包清理与失败保留；隔离目录未检出引擎时优先拒绝缺失配置和密钥不匹配，配置通过仍拒绝缺失引擎且不创建构建输入；真实打包入口拒绝引擎覆盖，默认开发构建保留同架构的签名输出。
- `publish-runtime.mjs`：首次联网前复制并校验本次发行快照，上传期间不再读取可重建的输出目录，成功或失败都删除快照；按签名清单版本在共享根创建目录，前缀与 `build.yml` 的 `defaultArtifactPrefix` 一致（tag 为 `release/`，main 为 `builds/main/`，其余分支为 `builds/manual/<分支 slug>/`），其下再接 `v<version>/runtime/linux/<arch>/`，--arch 默认 x64；`--design` 把同架构的设计组件按构建产物原名（`monkeyai-design-linux-<arch>.tar.gz`）放进同一个 `linux/<arch>/` 目录，版本隔离由上级 `v<version>` 承担，组件不在签名清单里所以只做同名同内容回读校验；上传不可覆盖的版本文件，遇到 HTTP 412 时从 WebDAV 流式读取已有文件并校验大小和 SHA-256；配置专用上传根时核验公开下载（runtime 与组件各自校验）后更新同目录 latest.json，沿用共享根时先读取公开索引检查版本，再暂存程序、许可、组件和索引。
- `publish-runtime.test.mjs`：真实 HTTP/WebDAV 验证两种架构的独立发布、连续版本、索引最后更新、共享根下按 tag 和架构隔离的程序、许可与索引、CI 架构参数、无上传根时的归档回退、发布中重建输出的隔离及同名文件冲突。验证设计验收先于发布，GitHub 回退只归档 runtime。
- `runtime-installer-config.mjs`：从公开下载根和单公钥生成安装配置；required 用于正式打包和发布预检，开发可缺省，错误不泄露密钥。
- `runtime-installer-config.d.mts`：上述构建配置与正式发行必填选项的类型边界。
- `test-runtime-install.mjs`：--arch 选择 x64/arm64，测试程序、Docker 平台和缓存保持一致，跨架构仿真为整组安装验收预留更长时限；bash、tcsh 各用全新 systemd 容器验收完整生命周期；普通容器另验自动手动模式、直接启动和维护互斥；复用测试与发行物，不挂载宿主数据。

- `prepare-win7-acceptance.mjs`：使用同一锁定 SDK 生成 Root、PTY、VT 和生命周期探针；仅 Root 探针强制 Openat 回退，并注入目录查询参数错误，验证真实重试分支；连同锁定 WinPTY、官方 Electron、许可及摘要准备验收工具包。
- `win7-acceptance.ps1`：PowerShell 2.0 验收入口；支持只执行 Go 终端原生探针，不使用发行主程序的 Node 模式。
- `win7-acceptance.test.mjs`：缺少套件、失败、异常、空输出、超时或跳过均不得记作原生验收通过。
- [fixtures/guidelines.md](fixtures/guidelines.md)：目标机自动探针与临时夹具。

- `activate-msvc.ps1`：`Import-Module Microsoft.VisualStudio.DevShell.dll` 后调用 `Enter-VsDevShell -VsInstallPath -DevCmdArguments '-arch=x64 -host_arch=x64'`。安装路径走参数，不拼 cmd 命令行，因此 `Program Files` 的空格不成问题；自己拼（`/s /c`、临时 .bat、`pushd` + 裸名 `call`）实测都会丢参数并以 exit code 21 结束，已全部删除。装了 C++ 工作负载的 VS 2017+ 必然带这个 DLL，缺失时脚本明确报错。DevShell 只改当前 PowerShell 进程，脚本最后按白名单把工具链变量写进 `GITHUB_ENV` 交给后续步骤。
  测试只覆盖带空格的路径：真实安装路径不含 `&`，而 cmd 对 `&` 会做二次解析，`call` 里的引号挡不住，这条边界守不住也不算回归。
- `prepare-win7-rust.mjs`：核对官方 nightly 清单，在独立缓存准备固定 Rust、rust-src 与 xwin；版本不符时重装 xwin。
- `rust-win7.mjs`：共享 MSVC/LLVM 构建环境、源码摘要与静态 CRT/PE 检查。
- `msvc-win7.mjs`：校验微软清单与安装包，锁文件变化时重新解包 SDK，并注入 LLVM 交叉编译参数。
- `msvc-win7.test.mjs`：拒绝被改动的安装包、清单外来源、未知工具链与越界 SDK 链接。
- `office-win7.mjs`：原生或交叉编译 Office；复用输入前校验源码、工具链、摘要和字体。
- `office-win7.test.mjs`：验证跨主机暂存、源码/字节/字体不一致拒绝和缓存隔离。
- `asar-path.mjs`：读 app.asar 的脚本共用：把归档里的正斜杠路径换成当前平台分隔符。@electron/asar 的 `searchNodeFromDirectory` 用 `p.split(path.sep)` 逐级查表，Windows 上正斜杠的**两层以上**路径会被当成单个键名，报 `was not found in this archive`；一层路径（如 `out/build-info.json`）碰巧不受影响，所以只在 win7 出包时暴露。
- `asar-path.test.mjs`：在 win32 语义下验证分隔符转换，并用真实归档复现反过来的失败，防止有人改回正斜杠。
- `tar-extract.mjs`：Win7 构建脚本共用的解包助手：把归档复制进目标目录，用 cwd 加纯相对名调用 tar，可选 `exclude` 跳过不需要的成员（ripgrep 的 `HomebrewFormula` 是符号链接，Windows runner 默认没有创建链接的权限，留着会让整次解包失败）。Windows 上 zip 走 `windowsBsdtar()`（System32 的 bsdtar，`gzip: false`）：PATH 里的 tar 是 Git 的 GNU tar，不认 zip；原来用 `Expand-Archive` 会逐块发 `Write-Progress`，被重定向后序列化成成片的 CLIXML，把构建日志淹没。
  Windows 的 GNU tar 把含冒号的参数当成 `host:path` 远程归档，`TAR_OPTIONS=--force-local` 只覆盖 `-f`、
  救不了 `-C`（实测 tar 1.35 下 `-C C:\...` 必然 Cannot open），所以参数里不能出现盘符。
- `ripgrep-win7.mjs`：原生或交叉编译固定 ripgrep/PCRE2，验证来源后提供 Go overlay。
- `go-win7.mjs`：同一临时 SDK 构建引擎与 runtime；后者固定 WinPTY，并记录可执行文件旁的 DLL、agent 与许可来源。
- `terminal-vt.mjs`：准备锁定解析资源；核对两端配置、滚动历史、精确依赖和内嵌摘要，并守住安装包探针里写死的 profile 与锁文件一致，source-only 不要求已安装 Node 依赖。
- `terminal-test.mjs`：终端跨语言、真实浏览器/两版 Electron 的交互和小帧回放门禁；独立执行链路压力，Windows 可强制 WinPTY。
- `terminal-package.mjs`：启动组包目录中的 runtime 和引擎，验证实际终端协议并记录二进制、许可摘要；Windows 上先核对随包 WinPTY 资源；不加载用户账号。
- `runtime-licenses.mjs`：从目标依赖图收集模块及嵌套许可；仅对模块名与真实本地目录同时匹配的内置办公专家排除第三方分类，仍检查其传递依赖；合并实际 Go 工具链与锁定 xterm 许可。按 esbuild 输出元数据收集进入设计 JS 的 npm 包许可。
- `runtime-licenses.test.mjs`：用本地 Go 模块验证办公专家精确识别、传递及嵌套许可保留，拒绝缺失或空许可与名称或目录不匹配的豁免。验证设计 JS 许可按实际输出选取并去重。纳入 `test:package`。
- `native-win7.mjs`：校验锁定的 node-pty npm 归档，从中只取 WinPTY 的 DLL、agent 与许可，准备 runtime 专用目录；不再提供 Node 绑定。
- `native-win7.test.mjs`：验证 runtime 的 WinPTY 目录混入旧绑定或许可被替换时无法通过，锁文件只覆盖 DLL 与 agent。
- `package-win7.test.mjs`：验证版本、资源与目标隔离；静态核对 MSVC 激活走 DevShell（真实验证由 win7 job 的 `pnpm package --win7` 完成，它必须实际调到 cl.exe）；约束源码测试的子模块前置条件和 Win7 smoke 的独立 CI 步骤。
- `verify-win7-package.mjs`：组装和签名后核对文件、执行节、完整 Go SDK 来源和兼容 CSS；最终阶段用 Electron 22 验证同一 ASAR 的隔离启动，失败阻止生成校验和及整理更新目录，另写 win7-startup-verification.json。

- `win7-css-transform.test.mjs`：验证固定尺寸输入框保留显式高度，并验证滚动条 auto 颜色重置不沿用祖先兼容颜色；验证百分比 calc/min/max/clamp 的单位、运算顺序、上下界优先级与拒绝边界，以及预乘 alpha、半透明端点与嵌套混色、命名主题与明暗强调色组合、命名主题内局部颜色的静态及运行时展开、根级联和子树继承（根级 `:root.dark` 按双重优先级覆盖，不混入普通深色子树）；读取实际浅色侧栏规则，核对根条件、优先级、壁纸和动态强调色的混色结果；核对构建生成的静态混色探测、源码顺序与样式层，并拒绝未知探测及外层条件；读取用户 Markdown 样式，核对代码和气泡内文件引用（含关闭排版后的引用与悬停）的前景色混色及回退的条件、样式层、声明顺序与优先级。

- `build-win7-css.mjs`：转换独立前端并严格扫描；仅允许登记的主题色与壁纸透明度写入，将默认值与混色规则打包成兼容版脚本并注入入口（默认 index.html，测试可指定预览页）；全部验证后写入，报告记录 CSS 与脚本摘要。
- `win7-css-runtime.mjs`：登记八项主题色和壁纸透明度，后者未写入时取零；自定义色或壁纸启用时标记根节点并随根属性重算混色，两者均关闭才清除覆盖，仅进入兼容产物。
- `win7-css-runtime.test.mjs`：读取实际壁纸选择器与表达式，测试主题补全按钮悬停色、卡片与代码块正文和标题纸色依赖，验证预设与自定义色下的明暗壁纸透明度、前景高亮、根属性覆盖、默认值与恢复；核对默认专家头像的源码赋值与侧栏提醒实际 CSS 可通过兼容构建；兼顾父级别名、独立脚本打包、浮雕输入框回退及未知赋值拒绝。
- `win7-css-runtime.browser.mjs`：传入转换前 CSS，对照 Chrome 原生混色与 Electron 22 实际兼容产物；核验来源摘要、四类主题、默认墨色与预设和自定义色、壁纸开关及透明度（含间接 alpha 别名）、侧栏高亮、设置弹层局部字色和输入框高度，使用隔离页面与用户目录。
- `win7-css-recipe.mjs`：计算转换与运行时混色源码、回退样式和锁文件指纹，供产物缓存键与记录共用。
- `win7-css-recipe.d.mts`：向 Vite 配置声明配方指纹接口。

- `win7-css-colors.mjs`：展开静态变量或保留运行时占位；百分比 calc/min/max/clamp 接受带单位校验的四则运算、括号和嵌套计算，clamp 下界优先，未知函数、错误参数、非有限值与非法单位仍拒绝；构建和浏览器共用预乘 alpha 混色与 sRGB 输出，零权重端点直接取原色，避免重复反预乘导致半透明色变亮。
- `win7-css-fallbacks.mjs`：就地展开 Tailwind 优化器生成的 `(color:color-mix(in lab,red,red))` 静态能力探测，混色转换为 RGB 后该探测恒真；保留外层条件、样式层和源码顺序，未知探测仍不放行。提供已审查的继承色、滚动条与布局回退。文本框按 field-sizing 在原生高度与实测高度间切换；滚动条颜色 auto 重置兼容颜色变量，不残留祖先颜色；用户气泡的代码按主色前景色混色；文件引用不要求 data-user-markdown，悬停也按同一前景色，冰川蓝和磨砂灰按浮雕字色覆盖，保留原规则的条件、样式层、声明顺序和选择器优先级；placeholder 按百分比换算透明度；浮雕普通输入框的最小高度按已核对的 1.5 行高换算 lh，未知场景仍拒绝。
- `win7-css-transform.mjs`：组合默认浅色根规则、命名根主题、明暗强调色与壁纸属性（含根级 `.dark` 的独立透明度覆盖），按类和类型优先级及源码顺序求值，区分根级 `:root.dark` 与普通 `.dark` 子树；`:root:not(.dark):not([data-theme])` 按三重优先级仅作用于未选命名主题的浅色根；别名先求值再继承，动态值须登记默认值；生成根活动标记下的运行时规则并镜像深色子树；明确限定命名主题的局部变量按根状态展开，其余未知局部颜色和跨层级联仍拒绝。

- `win7-toolchain.mjs`：准备固定 Librazy SDK，按宿主解包 tar.gz 或 ZIP；核验兼容源码，统一生成并校验仓库、发布提交与归档来源；检查 PE 架构、导入、Root 句柄删除及 Openat 回退链接。SDK 归档经 `download.mjs` 下载（79 MB，慢链路靠续传+重试），缓存目录由 `MONKEYAI_TOOLCHAIN_CACHE` 指定，CI 指到 workspace 外避免被 checkout 清掉。
- `win7-toolchain.test.mjs`：拒绝损坏归档、被改动的 SDK 源码和旧版或混合来源记录；源码摘要兼容 LF/CRLF，校验过程不改源码。
- `pe-file.mjs`：只读解析架构、导入、节与签名区域，以及版本资源里的文件版本（按资源目录逐级定位，不搜特征字节）；两者共用一份带边界检查的头部与节表解析；不加载代码。
- `pe-file.test.mjs`：验证固定摘要、损坏输入与兼容边界；真实 Windows 二进制的文件版本、没有版本资源与版本资源残缺。
- `pe-fixtures.mjs`：测试用真实 PE 夹具：@electron/windows-sign 的 signtool.exe（带版本资源）与 sharp 的 win32-x64 插件（N-API、无版本资源、导入兼容 Win7）；只读字节。
- `win7-imports.mjs`：拒绝不兼容静态导入；不代替动态 API 与目标机验收。
- `win7-imports.test.mjs`：拒绝锁定子模块的 ripgrep，放行导入兼容 Win7 的真实插件；由 test:win7-source 执行。
- `powershell-win7.mjs`：生成 Go overlay 和来源记录，校验链接的编码与剪贴板代码。
- `powershell-win7.test.mjs`：对锁定子模块验证 PowerShell 2.0 overlay、两类 PowerShell 的共享命令指引保留及 LF/CRLF 一致性，拒绝未经核对的源码；由 test:win7-source 执行。
- `electron-win7.mjs`：取得经锁定 SHA256 校验的 Windows x64 Electron 归档。

- `brand.mjs`：一键更换所有图标：从一张源图派生界面 logo、三平台应用图标、托盘图标。
- `browser-native-host.mjs`：实现 browser-native-host 的模块边界；用固定的 Go 工具链编译。
- `build-info.mjs`：收集提交、tag、构建者、目标与工具链版本，写进 out/build-info.json 并从 app.asar 读回核对。
- `build-info.test.mjs`：验证 build-info 的字段、写入位置与读回比对；临时 ASAR 等待写入流关闭后再读取和清理。
- `browser-smoke.mjs`：启动 Web 预览服务，将夹具地址交给桌面浏览器烟测，转发退出状态并关闭服务。
- `check-win7-css.mjs`：扫描 Web CSS 产物，打印摘要并写 .cache/win7-css-report.json；默认退出 0，--strict 拒绝发现项和扫描错误。
- `win7-css.mjs`：Chromium 108 分类与变量来源索引；保留选择器、条件和表达式位置，供 P3 直接复用，不证明完整级联可求值。
- `win7-css.test.mjs`：验证嵌套表达式、变量链、未知来源、条件、语法边界及报告/strict 契约。
- `check-layers.mjs`：层间依赖检查（含 Win7 宿主）：把 docs/ARCHITECTURE.md 第 9 节和 docs/UI-ARCHITECTURE.md 第 6 节的规则变成 CI 门禁。
- `contract-race.mjs`：用 -race 编一个 Go 运行时，让起真运行时的测试对着它跑：契约场景（假引擎）、真引擎场景（引擎编好了才跑）、设计能力的集成测试。
- `dpapi.mjs`：把 DPAPI 解密程序（apps/dpapi）编成 Windows 目标平台的 monkeyai-dpapi.exe，放到 apps/desktop/resources/bin/win-<arch>/；其它平台跳过，用固定的 Go 工具链。
- `artifact-webdav.mjs`：按 flavor 隔离的 desktop WebDAV 上传，Win7 使用独立宿主与 win7/x64 目录；ARTIFACTS_WEBDAV 为空时输出 configured=false，沿用 GitHub artifact；配置后通过 MKCOL/流式 PUT 上传到 `<WebDAV 根 URL>/[<前缀>/]<版本目录>/<平台>/<架构>/`，tag 发行固定前缀 `release` 且版本目录取 tag 名（`release/v26.1110.1/<平台>/<架构>/`），PR/main 用 `builds/` 前缀且版本目录取包版本；URL 凭据转 Basic Auth 且不进入日志；ARTIFACTS_WEBDAV_INSECURE=1 仅对 WebDAV 请求跳过 TLS 校验，默认严格校验；内置有限重试，更新索引最后上传，无额外 CLI 依赖。
- `artifact-webdav.test.mjs`：验证 Win7 目录隔离，并用本地 HTTP/自签名 HTTPS 服务验证 TLS 开关隔离、目录创建、Basic Auth、编码路径、上传内容和重试；覆盖凭据脱敏、配置校验、本地产物缺失拦截与 GitHub 回退。
- `desktop-session.mjs`：探测当前机器有无 GUI 登录会话（macOS 看 /dev/console 属主）；默认写 available 并告警，`--require` 在无 GUI 时以退出码 1 失败，供 workflow 的 continue-on-error 决定是否放行需要 WindowServer 的 Electron 冒烟；Linux 与 Windows 恒为可用，查询失败也按可用处理以免掩盖真实崩溃。
- `desktop-session.test.mjs`：验证有／无 GUI 的判定、非 macOS 放行、查询失败不静默跳过、探测与 --require 的告警文案差异，以及命令入口只在 --require 时以退出码表态。
- `engine-models.mjs`：从引擎生成 Web 和 Go 模型表。engine:check 只读核对两份完整内容并输出锁定修订，构建只写有差异的副本，保留 CRLF 检出。
- `engine-models.test.mjs`：引擎的模型能力表有两份副本：前端用的和 Go 内核嵌入的。pnpm engine 必须两份一起写，不然 pnpm test:runtime-go 的核对会失败；CRLF 检出保持原样，真实差异仍写回 LF。
- `engine-source.mjs`：实现 engine-source 的模块边界；入口 ENGINE_SUBMODULE、pinnedEngineRevision、resolveEngineSource。
- `engine-source.test.mjs`：验证 engine-source 的行为。
- `engine.mjs`：把 ohmyagent 从源码编成当前（或指定）平台的静态二进制，放到 apps/desktop/resources/bin/<os>-<arch>/。
- `gen-go-methods.mjs`：直接读取协议源定义，同步方法 JSON 与 Go 参数表；--check 同时核对两份产物，防止旧 JSON 和旧 Go 表相互验证。
- `harmony-hap-dep-seed.mjs`：把镜像里的 Electron OHOS 运行时、编译好的随包二进制、web/dist 与 desktop/out 铺进 harmony/，按 package-manifest 的路径复制原生产物，应用 harmony/patches 补丁并核对 libs 清单。逐语言校验鸿蒙桌面首启正文的文件、语言与书写方向，按实际权限声明补齐十语系统提示。
- `harmony-hap-sign.mjs`：鸿蒙签名；保留单 HAP 模板签名，双 HAP 使用官方 multiApp 组包并签外层；unsigned 双端模式仍生成 .app。
- `oem.mjs`：OEM 注入的唯一入口。`verify` 校验 profile（结构、素材规格、URL 规则、受限 Markdown 白名单），`apply` 按 target 生成桌面注入产物（oem/generated/，已 gitignore）或原地写入手机三端原生资源，`restore` 还原手机端 tracked 文件，`list` 列出可用 profile。桌面只写 generated，手机写 tracked 文件并由 restore 兜底。
- `oem-constants.mjs` / `oem-constants.d.mts`：构建期常量接缝。读 oem/generated/<brand>/brand.json 并给 Vite、electron-vite 与 vitest 内联；profile 缺失时回落到现网默认值，保证开发态与未接入时行为一致。
- `is-main.mjs`：按真实路径判断模块是否作为命令入口执行；各脚本共用，经软链调用也不会静默跳过。
- `layer-allowlist.json`：本目录的配置或资源文件。
- `model-brand-icons.mjs`：把用到的品牌图标从 @lobehub/icons-static-svg 抽成内联字符串。
- `notarization.mjs`：校验 API Key 或邮箱公证配置；准备临时私钥，并在成功或失败后清理。
- `office-preview-server.mjs`：按固定 Rust 工具链编译预览服务，以同目录的新文件原子替换 resources/bin 中的二进制，避免 macOS 拒绝启动原地覆盖的程序。固定版本已安装时本地探测后直接复用，避免每次dev启动联网同步，只有缺失时才安装且安装失败不吞错；交叉到 Windows 走 cargo-xwin，Linux 目标一律走 cargo-zigbuild 把 glibc 下限压到 2.28（宿主原生链接会随宿主 glibc 上浮），前置缺什么直接报出安装命令。
- `ohos-native-node-bin.mjs`：用 OHOS clang 编 deviceinfo、fileshare、netdns，用 Rust 1.96.0 编 vectorizer；它们都没有可用的官方 OHOS 预编译产物。
- `ohos-env.mjs`：鸿蒙构建环境与产物预检；构建前核对 DevEco SDK、Electron OHOS 运行时、Go/Rust 工具链及 OHOS target、hvigor/ohpm，并比对当前 uid 与 `GITHUB_WORKSPACE` 属主（容器身份必须与 runner 一致），构建后核对随包二进制均为 aarch64 且 `.node` 不含 TLSDESC。文件存在但当前用户打不开时报「没有访问权限」而不是「缺少」，避免把镜像权限问题误判成没装好。只读检查，不触发编译。
- `ohos-ripgrep.mjs`：从 ohmyagent 内嵌资产解出 ripgrep，写入前校验 hash（打包会 strip ELF，之后再校验无效）。
- `ohos-sharp-wasm.mjs`：把 @img/sharp-wasm32 与它的两个依赖装进 apps/desktop/node_modules；鸿蒙的 sharp 走 WebAssembly。
- `package-ci.mjs`：校验正式发行配置，准备公证环境并执行打包；转发原始退出码。
- `package-ci.test.mjs`：验证默认严格、runtime 公钥透传、未签名参数与凭据隔离、临时密钥清理和退出码。
- `package-config.mjs`：纯 Node 打包输入规则；统一宿主路径和产物命名，所有目标共用 MONKEYAI_UPDATE_BASE_URL 并追加各自目录，正式发行要求 runtime 公钥；预检和打包共用参数与签名条件（macOS 证书、Windows 签名平台），构建子进程的环境剥掉签名与公证凭据；artifactNameTemplate 与 artifactNamePrefixes 是未签名产物名（-unsigned）的唯一来源，electron-builder 参数、校验清单和更新索引都从这里取。
- `package-contents.mjs`：只读 ASAR 目录，核验应用根白名单和开发缓存；解包 worker 必须已登记，Linux Node 所需文件必须落在真实文件系统中，主入口保持归档。
- `package-contents.test.mjs`：经真实 builder 规范化与过滤器验证六个平台架构组合；用真实 ASAR 验证污染拦截、Linux worker 解包、依赖缺失和主入口保留。
- `package-fuses.mjs`：打包后核对 Electron fuses：electron-builder 按 electron-builder.yml 的 electronFuses 改写二进制。
- `package-fuses.test.mjs`：验证 package-fuses 的行为。
- `package-icons.mjs`：读取 macOS 产物的 ICNS；检查容器长度与普通屏幕、Retina 小图标帧。
- `package-manifest.mjs`：按现代/Win7 flavor 区分的安装包唯一清单：Resources/bin 的精确文件（Windows 目标含 runtime 的 winpty/ 子目录）、electron-builder 的 bin 过滤器与各平台 Resources 顶层白名单；鸿蒙预检、HAP 复制与 libs 校验共用原生产物路径。
- `package-manifest.test.mjs`：验证 bin 过滤器与清单一致、真实过滤器只放行清单文件、Resources 与 bin 的核验结果，以及鸿蒙包对 netdns 的收录和额外库的拒绝。覆盖 macOS 权限用途的语言目录、英语回退与拉美西语别名。
- `package-native.mjs`：二进制架构判断，sharp/vectorizer 各平台的 files 排除规则与打包后核验；不编译原生模块。
- `package-ohos.mjs`：鸿蒙正式编排入口先校验下载根、公钥和发行门禁，再调用 desktop/mobile 独立构建、双 HAP 签名合包和校验和；编译不接收签名凭据。
- `package-ohos.test.mjs`：真实 Node 构建子进程验证旧壳重建、公钥进入产物、签名凭据隔离及编译失败停止。核对十语随包正文、资源缺失时中止、实际权限与地区文本的重复构建。
- `package.mjs`：安装包构建与产物校验；Linux 准备并核验独立 Node、许可和解包依赖，同架构 Linux 宿主执行包内图片与设计 MCP 验收；两版 Windows 共用现代宿主的 publisherName，发行模式先过门禁并定下签名计划，核对磁盘空间，清空构建输入后逐个构建，核对清单、工具链、构建信息、图标、fuses、macOS 签名公证与 Windows 签名者后整理更新目录。
- `package.test.mjs`：验证打包输入、凭据隔离、构建输入清理、清单与工具链核对、构建信息读回、公证核对、资源完整性与 ICNS 兼容性；覆盖 YAML 的 LF/CRLF 与宿主路径语义。
- `release-gate.mjs`：发行门禁：工作区干净、HEAD 打着对应版本 tag、tag 最高、提交在 origin/main 上、不接受引擎源码覆盖。
- `release-gate.test.mjs`：用临时 git 仓库验证门禁的每一条拦截。
- `release.mjs`：一键发版准备：算下一个版本，同时准备桌面及 release-notes/mobile 的手机日志；桌面沿用非空要求，手机允许清空文件表示无变更，但未填写模板不通过。先按锁定引擎核对两份模型表，再跑 Web 测试与完整 Win7 前端构建，通过后才更新统一版本、提交两份日志并打 tag，可选推送并触发 build.yml。
- `release.test.mjs`：用临时 origin 与引擎子模块验证发版顺序。模型表过期、Web 测试或兼容构建失败时核对版本、提交及本地与远端标签。
- `runtime-go.mjs`：编译前核对协议源定义与 JSON、Go 产物，过期则拒绝构建；用固定工具链编译当前或指定平台的 runtime，向 Desktop 平台资源目录写入二进制与第三方许可；Windows 目标另准备锁定的 WinPTY 资源目录。
- `release-preflight.mjs`：在安装依赖前检查 tag、发行门禁、更新地址、签名和公证配置；不构建或发布产物。
- `release-preflight.test.mjs`：验证跨平台发行配置和 runtime 公钥必填、无依赖预检、凭据隔离、鸿蒙提前检查，以及工具链、缓存和 sandbox 开关。
- `sign-ohos.mjs`：本地补签名：拿已有的未签名 HAP 与 .app 模板，用 signature/{debug,release} 下的材料签名，可选 --install 装到设备；--mode release 用上架 Profile，--mode targeted 用同目录的 Targeted-Release Profile，两者不互相回退；不重跑 stage 与 hvigor。
- `signing-mode.mjs`：按平台签名凭据是否配齐判定本轮发行是否降级为未签名；只影响签名与公证，不改版本、来源与更新地址门禁；附写 GITHUB_OUTPUT 的命令入口。
- `signing-mode.test.mjs`：验证缺凭据、只配一半、配置齐全、空白凭据、Linux 无需凭据与 matrix 强制未签名，以及命令入口的 output 与告警。
- `sync-design-systems.mjs`：校验指定来源的设计系统清单，更新内置目录摘要和资源包 JSON。
- `toolchains.mjs`：工具链版本的唯一来源：读 go.mod 的 toolchain 行与 rust-toolchain.toml，注入 GOTOOLCHAIN，核对二进制的 Go 版本。
- `toolchains.test.mjs`：核对各 Go 模块与二进制的工具链版本，验证日常 CI 在离线测试和扫描前准备并导出锁定版本，以及 Runtime 发行工作流安装的编译器版本。
- `update-feed.mjs`：实现 update-feed 的模块边界；入口 releaseNotesFile、releaseNotesHistory、updateFeedUrl、stageUpdateFeed；索引只带最近 15 个版本的日志；整理的产物名按 package-config 的 artifactNamePrefixes 匹配，未签名包带 -unsigned。
- `update-feed.test.mjs`：验证 update-feed 的行为。
- `verify-release.mjs`：实现 verify-release 的模块边界；入口 verifyRelease。
- `verify-release.test.mjs`：验证 verify-release 的行为。
- `version-format.mjs`：版本号 YY.MDD.N 的唯一解析与校验：version.mjs 生成、verify-release.mjs 校验 tag，两边共用一套规则；日期按 Asia/Shanghai。另含 HarmonyOS versionCode 的映射（versionCodeOf：YYMMDD + 两位当天序号）。
- `version.mjs`：同步各宿主与手机原生的版本号：YY.MDD.N —— 年（两位）. 月日（月不补零、日补零）. 当天第几个包；写 apps/desktop/package.json、apps/desktop-win7/package.json、mobile/package.json，两端鸿蒙 AppScope/app.json5（JSON5，按字段名替换以保留注释）与 ohpm 清单（harmony/oh-package.json5、harmony/electron/oh-package.json5），以及 mobile 的 Android versionName/versionCode 与 iOS 全部 MARKETING_VERSION/CURRENT_PROJECT_VERSION；保留注释，返回完整文件清单供发版提交；新版本必须高于当前版本。手机原生清单缺字段时整次拒绝，不写一半。打包时 package-ohos.mjs 复用 writeHarmonyOhpmVersions，不再各写一份。
- `version.test.mjs`：验证 version 的行为。
- `win-sign.mjs`：Windows Authenticode 签名的唯一实现；electron-builder 的 `win.signtoolOptions.sign` 钩子是两个 `scripts/win-sign.cjs`：`apps/desktop/scripts/` 里那份含实现，`apps/desktop-win7/scripts/` 里那份只转发过去。Win7 不能直接写 `../desktop/scripts/win-sign.cjs`——electron-builder 26 的 `resolveFunction` 只接受 workspace root 内的钩子路径，而 pnpm workspace 根在上两级，且它 `getWorkspaceRoot()` 在 workspace 探测失败时会退化成 projectDir，于是跨包路径必被判越界。读签名时 `Get-AuthenticodeSignature` 只负责信任链状态，签名者证书在它返回 `$null` 时用 `X509Certificate.CreateFromSignedFile` 兜底（实测 pwsh.exe 在资源管理器里签名有效，cmdlet 却给出空 Status 与空 Subject），状态为空时不判定为无效签名。其余内容：签名平台配置、上传签名并原子替换、PE 签名表解析、签名者识别与发布者核对；跨平台读取签名者未签名属性中的 RFC 3161/传统时间戳，补足 Windows 未返回时间戳证书的情况；附 inspect/sign 命令行。
- `win-sign.test.mjs`：用本机 http 服务验证上传、轮询取回与失败不改文件；验证 PE 与时间戳解析、Windows 漏判回退、主题解析、签名者识别与发布者匹配。

- `prepare-win7-rust.mjs`：Win7 的固定 Rust、nightly rust-src 与 xwin。nightly 清单的手写下载按 `RUSTUP_DIST_SERVER` 先镜像后官方（路径照搬、摘要仍按锁校验）；`cargo install xwin` 用独立 CARGO_HOME，优先用 CI_CARGO_REGISTRY，未设置时只在使用上海交大工具链时配置南阳理工稀疏索引，已有 `replace-with` 时不覆盖。顶层副作用收在 `isMain` 后面，测试可以安全 import；`prepare-win7-rust.test.mjs` 覆盖镜像推导与非法值，纳入 test:package。
- `download.mjs`：构建输入的下载层；`downloadFile` 用 `<target>.part` 断点续传（Range 不被支持时从头写）、按次重试、摘要核验通过才改名成目标文件，超时保留已下载字节，其余错误清掉临时文件。`download.test.mjs` 覆盖续传、摘要不符、忽略 Range 与全部失败的报错格式；纳入 test:package。
- `node-runtime.mjs`：按官方锁文件准备 Linux x64/arm64 Node；下载、缓存、二进制与许可逐层核验，失败保留旧产物，开发和打包共用。归档地址默认取官网，`MONKEYAI_NODE_DIST_MIRROR` 可指向镜像（`.../dist/` 或 `.../dist/vX.Y.Z/` 都认，http/https 皆可），镜像在前、官网兜底；两个来源共用锁里的 sha256，镜像不通或摘要不符都会继续回落到下一个来源。不复用 `NPM_CONFIG_REGISTRY`：那是包仓库，二进制目录各家不同。
- `node-runtime.test.mjs`：验证坏下载、坏缓存不覆盖旧 Node，以及未知架构拒绝和 Linux 打包步骤；纳入 test:package。

- `upload-resource-oss.mjs`：按 `ARTIFACTS_OSSURL_API` 申请写/读链接并直传资源包；`ARTIFACTS_WEBDAV_INSECURE=1` 时仅签名接口跳过 TLS 校验（自签服务），不修改全局 TLS，OSS 直传和平台回传仍走系统校验；`OEM_CALLBACK_URL` 必须带 ticket，回传失败让构建失败。

- `package-cloud-design.mjs`：由 package-runtime 调用。按架构组装 Node、原生图片库、共享设计服务及整图专家，生成 SHA-256 文件清单、压缩资源及包含 JS 和原生依赖的许可。

- `test-cloud-design.mjs`：在隔离容器内以普通用户运行单文件 serve，验收图片设计、会话选模与重连读取。按宿主与目标架构分配两次设计注册和整组验收时限。`--previous` 使用两版配套引擎验证升级和回退。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
# 手机端与双端鸿蒙构建

签名模式：release 排除文件名包含 targeted 的 .p7b；targeted 只选此类 Profile（不区分大小写），共享 signature/release 的证书和密钥库，缺少匹配文件时不回退。

- `build-ohos-desktop.mjs`：独立桌面 HAP 构建，版本注入、壳重建、stage 和 release assemble；不签名。
- `build-ohos-mobile.mjs`：独立手机 HAP 构建，复用上游版本编码，固定 prod + release，隔离签名环境。
- `package-ohos.mjs`：编排两个构建入口与双 HAP 签名，生成同时包含两端的 .app 和校验和。
- `sign-ohos.mjs`：默认收集两端已构建的全部 HAP（仅一端也出 .app）；官方 multiApp 统一 pack.info，再签各 HAP、原样装回模板并签外层；显式 --hap 保留单包用法。
- `harmony-hap-sign.mjs`：包含包内元数据一致性检查与官方多工程组包；unsigned 模式也输出双端 .app。
