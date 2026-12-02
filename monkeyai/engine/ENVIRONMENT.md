# 宿主环境执行层

已提供 Docker/gVisor 执行层、普通目录持久存储、后台预设与配额调度、签名目标同步和 engine 执行循环。已接入隔离网络和受限公网出站策略；已接入 standalone 登录与启动，详见 [运行时编排](RUNTIME.md)；客户端页面尚未接入。按照当前实施安排，源码先完成，真实宿主统一人工验收。

## 使用入口

安装器生成的 `/etc/monkeyai-engine/config.json` 决定数据目录。执行层只连接本地 `/var/run/docker.sock`，不接受任意 socket、运行时名称、宿主路径、挂载参数或宿主命令。

```bash
sudo /opt/monkeyai-engine/current/bin/monkeyai-engine environment apply --file environment.json
sudo /opt/monkeyai-engine/current/bin/monkeyai-engine environment inspect --id env-demo
```

[规格示例](examples/environment.json)中的镜像和摘要是占位值，人工验收时替换成真实的、匹配宿主架构的镜像。镜像必须有持续运行的 Entrypoint/Cmd，允许 UID/GID 1000 访问；宿主不会执行镜像内安装脚本或覆盖其启动命令。

`apply` 同步返回本地检查点；失败同时输出当前状态和错误。`inspect` 分别返回保存的状态和 Docker 实际状态，`workload_verified` 保持 false。`running` 只代表观察到容器进程运行，不代表 runtime 已登录、后台已连接或隔离验收通过。

## 宿主排障

Firecracker 环境在虚拟机内以 root:root 安装和运行 runtime，HOME 为 `/root`，工作目录为 `/workspace`。宿主上的 VMM 仍以每个实例的独立非 root UID 运行。设备登录失败时，宿主日志显示 guest 操作名、runtime 提供的已知原因及可用的退出码，不记录设备码、令牌或原始 stderr。

Firecracker 自检和正式 VM 都为 jail 内的 `/dev` 创建独立于宿主的临时挂载。磁盘和模板保留在所选数据目录，支持其挂载点带 `nodev`；不要修改整块磁盘的挂载选项。该能力不等于支持 `noexec`：jailer 仍需执行 jail 内的 VMM。

新建环境先验证中心仓库的固定平台清单，命中本地模板时仍校验模板完整性，但不再下载配置和镜像层。相同模板由一个任务下载和转换，其余任务可取消地等待；不同模板在宿主容量允许时可并行。模板被使用到环境盘登记完成前不允许回收。Engine 日志的 `environment_id`、`cache_hit` 和 `elapsed` 可用于区分缓存等待、下载、转换及实例建盘，guest 响应等待在 debug 日志中记录。

在安装 Engine 的 Linux 宿主以 root 执行（以下假定二进制已在 PATH）：

```bash
monkeyai-engine environment snapshot
monkeyai-engine environment inspect --id env-demo
monkeyai-engine environment logs --id env-demo -n 100
systemd-cgls --unit monkeyai-vm.slice
```

`snapshot` 返回 JSON 快照，包含已停止和已删除环境。每行的 `phase` 是生命周期检查点；`observation`、`guest` 和 `runtime` 来自同实例同代次的最近一次 worker 检查，Firecracker 的观测时间见 `observed_at`。没有证据时显示 `unknown`，不适用时为 `n/a`。列表不会启动 VM、探测 guest 或触发登录。宿主离线或 Engine 已停时，历史观测不代表当前状态；实时实例阶段用 `inspect` 查询。

`logs` 按环境查 Firecracker 的宿主 unit，即使临时服务已经退出，也可查询 journal 尚保留的记录。普通 VM 只将标准错误写入 journal；不包含 guest 业务日志。新启动的 VM 各有独立服务并归入 `monkeyai-vm.slice`；升级前正在运行的服务不迁移，下次正常启动后进入新分组。

## 生命周期与恢复

| 操作 | 规格变化 | 行为 |
| --- | --- | --- |
| 创建 | 新环境、新实例，generation=1，running | 准备 server 镜像和持久卷；persistent_container=true 的新容器根文件系统可写 |
| 重试 | 同一 generation、相同规格 | 认领已存在且标签与规格指纹匹配的实例 |
| 停止 | generation 加一，stopped，其余不变 | SIGTERM，20 秒后必要时 SIGKILL；持久模式保留容器和系统可写层，清理旧 runtime exec 记录 |
| 再次启动 | 已确认停止，generation 加一，running | 持久模式复用原 instance_id 和容器，重新启动并核对 runtime；旧协议仍创建新实例 |
| 删除 | generation 加一，deleted，其余不变 | 删除容器及系统可写层，保存环境墓碑和三个持久目录 |

旧代次和同代次不同规格均拒绝。进程自行退出、启动失败或发现已运行实例消失时，不自动再次执行镜像命令；先以更高代次确认停止，再显式启动。持久容器丢失会报错，不静默重建空系统；删除后的实例 ID 保留回收标记，不能再次使用。

每环境使用跨进程文件锁。`serve` 每 3 秒通过签名 exchange 同步目标，先写本地日志，再异步执行；每宿主同时只执行一个环境任务。更高代次目标会取消正在执行的旧任务，等待返回后再清理。结果先落盘，再上报，收到后台确认后才标记已确认；断网或重启可重传。运行中实例每 30 秒检查，退出或检查失败报告 failed，不自动重新执行镜像。失败后通过新的停止／删除目标清理，再显式启动。独立 CLI 与守护进程共用环境锁，避免并发修改。

无法确定归属、状态损坏、实例仍运行、挂载回收失败、cgroup 仍含进程时，保留失败状态以便重试，不报告回收成功。实例回收不删除持久目录，不执行全局 prune。持久数据 purge 与保留期限属于后续运维功能；镜像缓存 GC 已接入。

## 存储与资源

| 资源 | 实现 |
| --- | --- |
| 项目目录 | `/workspace`，独立持久卷 |
| 用户目录 | `/home/monkey`，HOME 固定指向此处 |
| runtime 数据 | `/var/lib/monkeyai`，独立持久卷，编排以其 state 子目录传给现有 standalone state-dir |
| 系统根目录 | 持久模式的新容器可写，停止／启动保留；已有只读容器保留原配置 |
| CPU | 实例父 cgroup 的 `cpu.max` |
| 内存 | 实例父 cgroup 的 `memory.max`，swap=0，包含辅助进程与临时文件 |
| 宿主线程／进程 | `host_tasks` → 父 cgroup `pids.max` |
| 沙箱内任务 | 固定 512，含线程，OCI `RLIMIT_NPROC` 的软／硬值均为 512 |
| 临时目录 | `/tmp` 使用预算的一半，`/run`、`/dev/shm` 各四分之一，均为有界 tmpfs |
| 持久目录 | 项目、用户目录和 runtime 状态持久保存，暂不实施磁盘容量／inode 限制 |

数据使用普通目录持久保存，不要求文件系统项目配额，不分配虚拟磁盘。卷映射在创建目录前原子保存；失败可重试。目录绑定到环境，禁止跨环境复用、改变用途、符号链接或映射丢失时接管已有目录。旧版带 project ID 的卷需要单独迁移，安装器不自动清除配额或修改数据。

后台仅在当前代次停止或删除确认后释放计算预留。持久目录不设置容量／inode 限额，不参与用户磁盘额度或宿主磁盘预留；磁盘空间由管理员维护。

固定 gVisor shim 的 `shim_cgroup` 字段没有实际移动进程，因此在用户程序启动前核对 shim 可执行文件，将 shim 和已有子进程纳入实例父限额组，并检查沙箱及辅助进程归属。沙箱任务上限独立固定为 512，含线程，使用 OCI RLIMIT_NPROC 的相同软／硬值；不复用 host_tasks，也暂不接受调用方传入 sandbox_tasks。固定版本 release-20261026.0 的内核任务创建路径执行用户计数校验，UID 1000、空 capabilities 和 no-new-privileges 保证任务无法提高硬限额或取得初始用户命名空间的绕过特权。每个环境独占一个 gVisor 沙箱，计数不与其他环境共享。

启动和运行核对检查已保存 OCI 规格的身份与限额。升级前先停止旧实例；缺少新限制的旧 OCI 实例不会自动获得限额，运行检查会尝试终止并上报失败，须完成停止清理后显式创建新实例。后续加入 exec／standalone 编排时也必须保持相同身份、任务限额和权限约束。

## 隔离和镜像准备

支持 `network_policy=isolated` 和 `public-only`。Docker 自动分配每实例独立网络、DNS 和 NAT，engine 管理公网出站限制。无需手动配置地址池，详见 [网络说明](NETWORK.md)。

收到后台目标时，若省略 `sandbox_root`，仅首次创建（第 1 代、running）的持久环境默认为 UID/GID 0。显式 false 和非持久环境仍为 UID/GID 1000。已有环境重放、停启及 engine 重启均沿用原身份，不原地提权。HOME 挂载位置不变。两种身份均清空 capabilities，启用 no-new-privileges，限制设备和 proc/sys，拒绝镜像 VOLUME 和任意宿主路径。root 环境将 runtime 父卷只读挂载，仅对 state 和 state.maintenance.lock 建立可写子挂载；不能仅靠 Unix 文件所有者保护发行文件。

上文 UID 1000 的 RLIMIT_NPROC 验证不适用于 UID 0。两种身份均保留宿主 cgroup 的 CPU、内存和 pids 上限。部署前须在专用 gVisor 节点验证实际工作负载的限额、网络隔离及持久卷，定期更新宿主内核、Docker 和 runsc。宿主服务不得执行用户可写卷里的程序，也不要把这些卷复用于其他环境。

镜像通过 Docker API 拉取和解包，只接受固定 SHA-256 与匹配的 Linux 架构，拒绝镜像声明匿名卷。准备超时 15 分钟，拉取后镜像报告大小上限 16 GiB；拉取前检查空间余量。Docker 执行解包，不提供原驱动逐层压缩流的硬上限。runsc 使用 `--overlay2=none`，将根文件系统写入 Docker 持久层，避免默认 root:self 写层在停止后丢失修改。持久化不授予 UID 1000 额外系统权限；`/tmp`、`/run`、`/dev/shm` 和进程内存不保留。已有只读容器保持 ReadonlyRootfs，不在接管时修改配置。

镜像缓存已加入总预算、磁盘／inode 余量准入及受保护引用的 LRU 回收，停止但保留容器的镜像仍受保护，详见 [缓存治理](CACHE.md)。宿主只从当前 server 的 environments 仓库拉取，使用宿主身份签名的短期只读凭据；资源未在 server 准备完成时不回源公网。runtime 更新协议2直接下载 server 缓存的官方单文件；宿主用本架构、无网络和用户数据挂载的临时 gVisor 容器核对 bundle 信息，优先复用匹配 OhMyAgent，缺失时自动释放。程序验证及切换不重建用户容器，旧四文件协议1仍兼容，接口见 [客户端契约](../design/environment-client-api.md)。

## 后台接入

安装的 systemd 服务通过 `serve` 同时上报心跳并同步目标，宿主无需入站控制端口。宿主默认禁止调度，管理员另行设置容量并启用；调度还要求预检通过、架构匹配、协议为 1，心跳与同步均在 90 秒内。安装心跳的 `workload_enabled=false` 保留为尚未完成整体能力验收的标记，不能将其当作调度开关；环境响应的 `workload_verified=false` 同样不代表容器运行状态。

后台与宿主离线时，已运行实例继续运行，停止／删除目标等恢复通信后执行；不会自动在其他宿主启动相同持久目录。签名身份撤销会停止命令循环，但不会自动清理已运行容器。需先停止并确认环境再撤销宿主；失联节点的强制隔离需要外部运维措施。协议与操作示例见 [控制链路说明](../design/environment-control.md)。

## 后续人工验收

- 创建后在三个目录和允许写入的系统目录写入文件，停止／启动后检查容器 ID、内容和权限；删除后仅验证三个持久目录保留。
- CPU、内存、swap、辅助进程实际归属与超限行为；验证 512 沙箱任务下的压力、并发创建与跨环境隔离。
- 项目、用户和 runtime 目录在重建后的保留、权限隔离及磁盘满时的错误恢复。
- isolated 无外联；public-only 公网端口与固定 DNS 可达，私网、宿主、元数据、跨实例和非允许端口不可达；普通用户权限、已有只读容器兼容及新容器持久写入。
- engine／Docker／宿主重启、创建中断、退出后不自动执行、重复及过期命令、回收失败重试。
- AMD64 与 ARM64 分别原生验收；完成 runtime 编排后再做客户端闭环。
