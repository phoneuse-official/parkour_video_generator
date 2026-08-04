# Remix 生产运行日志（2026-08-04 UTC）

本日志续接 [`remix-runtime-operations-2026-08-01-to-03.md`](./remix-runtime-operations-2026-08-01-to-03.md)。所有时间均为 UTC。

## 固定生产合同与运行门禁

- Remix 仅使用来源音频与独立提取的正文/Hard-ad B-roll；最终画布保持既有跑酷模板、我方 `peter_interviewcoder` / Stewie 与我方字幕。
- Hard ad 在同一模板内重组为两段产品视频与一张 coupon 图；不允许原片整帧、旧 Peter、绿幕套娃、raw CTA 或 master-in-master。
- 每批最多 40 个 variants；全局最多 4 processing，单一 parent 最多 3 processing。
- 任一 FAILED、意外 PAUSED，或终态后 90 秒仍没有 available artifact，立即停止继续放量。
- 每个来源 8/8 收口时核验 artifact/file/size/source key/group/delivery root/semantic alias；每批 40/40 后重做整批验收和跨来源完整文件读取。
- Exclusive 在 Remix 全部 520 份完成并通过最终审计前继续 PAUSED。

## 当前生产基线

- 生产 release：`308aba375dd048b082a7ba799ba927b2a64f0956`；核心服务与 release monitor 均 active。
- 前六个有界批次均为 40/40 COMPLETED、0 FAILED，并通过整批持久交付与视觉验收；累计 Remix 为 369/520 COMPLETED。
- 第七批范围：`job_4afb44d5` 41–48、`job_8a5fc315` 36–43、`job_12bc4453` 38–45、`job_af628dc0` 36–43、`job_e6103ade` 28–35。

### 2026-08-04 00:03 UTC — 第七批跨日运行快照

- 第七批为 4 COMPLETED / 4 PROCESSING / 32 QUEUED / 0 FAILED / 0 PAUSED / 0 artifact overdue。
- 四条活跃任务分别在 Subtitle Render 98% 与 Background Composite 60–68%，心跳更新至 00:03 UTC；没有假活或丢任务迹象。
- 磁盘在本批启动阶段约 48.3GB 可用；继续保持既有并发和 artifact 门禁，不因 UTC 跨日重启或重排队列。

### 2026-08-04 00:24–00:25 UTC — 第七批 `job_4afb44d5` 8/8 收口

- `job_4afb44d5` 本批 variant 41–48 精确 8/8 COMPLETED；第七批达到 10/40，继续 0 FAILED / 0 PAUSED / 0 artifact overdue。
- 8/8 来源级持久交付验收通过：各自恰好 1 条 available remix artifact，真实文件存在/尺寸、source key、group/delivery root 与 semantic alias 全部一致，0 errors。
- `job_8a5fc315` 已自然接管释放的槽位；保持既有 4/3 并发约束。

### 2026-08-04 00:46–00:47 UTC — 第七批 `job_8a5fc315` 8/8 收口

- `job_8a5fc315` 本批 variant 36–43 精确 8/8 COMPLETED；第七批达到 17/40，继续 0 FAILED / 0 PAUSED / 0 artifact overdue。
- 8/8 来源级持久交付验收通过：每份恰好 1 条 available remix artifact，持久文件存在/尺寸、source key、group/delivery root 与 semantic alias 全部一致，0 errors。
- `job_12bc4453` 已形成 1 COMPLETED / 3 PROCESSING / 4 QUEUED；未改变并发或队列顺序。

### 2026-08-04 00:56–00:58 UTC — 第七批 20/40 中点复核

- 精确批次状态为 20 COMPLETED / 4 PROCESSING / 16 QUEUED / 0 FAILED / 0 PAUSED / 0 artifact overdue；来源分布为 `job_4afb44d5` 8、`job_8a5fc315` 8、`job_12bc4453` 4。
- 20/20 独立持久交付验收通过；artifact 相对任务终态的落库延迟为 2.430–26.924 秒，中位数 13.566 秒。
- 抽检 `job_12bc4453_v41_939049` 的正文与 CTA 联系表：最终画布持续为跑酷模板，正文来源画面仅作为独立 B-roll 卡片回贴；`peter_interviewcoder` 未镜像；Hard ad 在同一模板内使用产品素材与 coupon 图，未出现原片整帧、旧 Peter、绿幕套娃、raw CTA 或 master-in-master。
- 视觉证据保存在生产机 `/data/parkourforge/runtime/ops/seventh-batch-visual/12bc-v41-full.jpg` 与 `/data/parkourforge/runtime/ops/seventh-batch-visual/12bc-v41-cta.jpg`；中点门禁通过，继续既有有界并发。

### 2026-08-04 01:25 UTC — 第七批 `job_12bc4453` 8/8 收口

- `job_12bc4453` 本批 variant 38–45 精确 8/8 COMPLETED；该来源最后一份在 Subtitle Render 98% 保持秒级心跳后正常完成，没有重启或重复投放活任务。
- 8/8 来源级持久交付验收通过：每份恰好 1 条 available remix artifact，真实文件存在/尺寸、source key、group/delivery root 与 `remix:<job_id>` semantic alias 全部一致，0 errors。
- 第七批达到 28/40，继续 0 FAILED / 0 PAUSED / 0 artifact overdue；余下为 `job_af628dc0` 与 `job_e6103ade`。

### 2026-08-04 01:38 UTC — 第七批 `job_af628dc0` 8/8 收口

- `job_af628dc0` 本批 variant 36–43 精确 8/8 COMPLETED；第七批达到 32/40，继续 0 FAILED / 0 PAUSED / 0 artifact overdue。
- 8/8 来源级持久交付验收通过：每份恰好 1 条 available remix artifact，真实文件存在/尺寸、source key、group/delivery root 与 semantic alias 全部一致，0 errors。
- 第七批仅余 `job_e6103ade` variant 28–35；继续按 4 个全局并发上限收尾，不提前启动下一批。

### 2026-08-04 02:10 UTC — 第七批 40/40 完整收口

- 第七批最终为 40 COMPLETED / 0 FAILED / 0 live / 0 artifact overdue；五个来源各精确 8 份，累计 Remix 达到 409/520 COMPLETED，余 111 PAUSED。
- 独立从 jobs DB 与 artifact authority 重新读取 40 行：40/40 各自恰好 1 条 available remix artifact，真实文件存在且尺寸匹配，source key、group/delivery root 与 semantic alias 全部一致，0 errors。
- artifact 登记延迟为 2.378–27.993 秒，中位数 13.764 秒。五个来源各完整读取 1 个成片并计算 SHA-256，共读取 279,982,386 字节；五个内容哈希均与其 content-addressed 文件名一致。
- 五来源正文与 CTA 联系表人工复核通过：最终画布持续为跑酷模板，来源正文仅作为独立 B-roll 卡片；我方 Peter/Stewie 与字幕正常，`peter_interviewcoder` 未镜像。Hard ad 均在模板内按时间线使用两段产品视频与一张 coupon 图，没有原片整帧、旧 Peter、绿幕套娃、raw CTA 或 master-in-master。
- 视觉证据保存在生产机 `/data/parkourforge/runtime/ops/seventh-batch-final-visual/`。web、video worker、production worker、exclusive worker、scheduler 与 release monitor 全 active；磁盘可用 51,636,576,256 字节。

### 2026-08-04 02:13 UTC — 第八批精确启动

- 启动前全局基线为 409 COMPLETED / 111 PAUSED；精确选择 `job_4afb44d5` 49–56、`job_8a5fc315` 44–51、`job_12bc4453` 46–53、`job_af628dc0` 44–51、`job_e6103ade` 36–43，共 40 个且全部 PAUSED、无重复。
- 通过正式鉴权 `batch-action start` 启动 40/40，0 skipped / 0 missing；启动快照为 4 PROCESSING / 36 QUEUED / 0 FAILED / 0 PAUSED / 0 artifact overdue。
- 新的精确批次监测已挂载，保持全局最多 4、单一 parent 最多 3 的有界并发。Exclusive 继续 PAUSED。

### 2026-08-04 03:00 UTC — 第八批 `job_4afb44d5` 8/8 收口

- `job_4afb44d5` 本批 variant 49–56 精确 8/8 COMPLETED；第八批达到 11/40，继续 0 FAILED / 0 PAUSED / 0 artifact overdue。
- 8/8 来源级持久交付验收通过：每份恰好 1 条 available remix artifact，真实文件存在/尺寸、source key、group/delivery root 与 semantic alias 全部一致，0 errors。
- 期间一份合成任务曾在 DB 停留 10% 约 5 分钟，但真实 mosaic 文件持续增长，随后自行推进到 68% 并正常完成；没有误重启或重复投放活任务。

### 2026-08-04 03:23 UTC — 第八批 `job_8a5fc315` 8/8 收口

- `job_8a5fc315` 本批 variant 44–51 精确 8/8 COMPLETED；第八批达到 18/40，继续 0 FAILED / 0 PAUSED / 0 artifact overdue。
- 8/8 来源级持久交付验收通过：每份恰好 1 条 available remix artifact，真实文件存在/尺寸、source key、group/delivery root 与 semantic alias 全部一致，0 errors。

### 2026-08-04 03:31 UTC — 第八批 20/40 中点复核

- 精确状态为 20 COMPLETED / 4 PROCESSING / 16 QUEUED / 0 FAILED / 0 PAUSED / 0 artifact overdue；来源分布为 `job_4afb44d5` 8、`job_8a5fc315` 8、`job_12bc4453` 4。
- 20/20 独立持久交付复核通过，0 errors；artifact 登记延迟为 3.105–23.610 秒，中位数 11.066 秒。
- 抽检 `job_12bc4453` variant 46 的完整时间线与 CTA：来源正文仅以独立 B-roll 卡片出现，跑酷模板、我方字幕和 `peter_interviewcoder` / Stewie 正常；Hard ad 保持两段产品视频与一张 coupon 图，没有原片整帧、旧 Peter、绿幕套娃、raw CTA 或 master-in-master。
- 视觉证据保存在生产机 `/data/parkourforge/runtime/ops/eighth-batch-midpoint-visual/`；中点门禁通过，继续有界运行。

### 2026-08-04 03:33 UTC — 精确监测瞬时 DB 打开失败与恢复

- 第八批精确监测进程遇到一次 `sqlite3.OperationalError: unable to open database file` 后退出；任务队列没有失败或暂停。
- 立即复核 jobs DB 与 artifact DB：文件/父目录存在且可读，两个 `pragma quick_check` 均为 `ok`；核心 worker/scheduler/release monitor 全 active，磁盘可用 50,950,979,584 字节。判定为监测侧瞬时打开失败，不对活任务做重启。
- 新监测从同一精确范围恢复，使用 SQLite read-only URI、10 秒打开等待与最多 4 次连续错误重试；恢复快照仍为 20 COMPLETED / 4 PROCESSING / 16 QUEUED / 0 FAILED / 0 PAUSED / 0 artifact overdue。

### 2026-08-04 03:56 UTC — 第八批 `job_12bc4453` 8/8 收口

- `job_12bc4453` 本批 variant 46–53 精确 8/8 COMPLETED；第八批达到 27/40，继续 0 FAILED / 0 PAUSED / 0 artifact overdue。
- 8/8 来源级持久交付验收通过：每份恰好 1 条 available remix artifact，真实文件存在/尺寸、source key、group/delivery root 与 semantic alias 全部一致，0 errors。

### 2026-08-04 04:05–04:19 UTC — 自治窗口验收发现收口与部署前真实复验

- 外部只读验收确认：`issue_is_minor_edge_background_leak` 对单个 ≤0.3 秒窗口的豁免没有单片总量帽，密集 160ms 发现可以平铺覆盖大段画面。修复按时间区间并集计数，单片累计最多允许 1.0 秒；超过后每个精确窗口重新进入既有安全恢复，而不是合并成会删除中间有效 B-roll 的宽区间。
- 使用生产 `job_43380fc7` 的真实 dense QA 与 V5 plan 本地回放：35 个 blockers（其中 24 个短边漏）、短漏并集 3.965 秒；新链产生精确 35 个恢复事件（32 `restore_regions`、3 `omit`），0 uncovered、bookkeeping pass。当前恢复上限为 96 个精确区间，因此没有重现早期 12-action 预算耗尽。
- 仓库内新增磁盘压力回收器与 5 分钟 systemd timer。每个候选在清理前必须实时通过 `job_dir_reclaim_verdict`；未铺片 master、正在渲染的 parent 和无快照输入保持保护。部署激活时会停掉仓库外 `/root/claude-batch/janitor.py` 对应的 `pf-janitor.service`，由受版本控制、可测试、受部署守卫覆盖的 timer 单独接管。
- InterviewCoder hard-ad 三块固定裁剪坐标现在与生产素材 SHA-256 `178b2786…e1017` 绑定；上传内容更换会在 ffmpeg 前响亮失败，不能拿旧坐标对新像素生成“门禁全绿的垃圾三件套”。
- 部署治理、systemd snapshot/rollback/finalizer、shell syntax、compileall 与 diff check 全通过；video-worker 全套为 794/794。
- 部署前从生产快照拉回真实 `job_8a5fc315` 输入，在本机以当前代码完整重渲染：55.263 秒、1080×1920、30fps、H.264 + AAC 双声道、42,258,429 bytes。compose proof 通过：正文 252 帧只读独立 B-roll，hard-ad 273/273 帧按两视频 + coupon 重组、我方人物 264 帧，source-region/chroma fallback=0、Interview Peter 禁止镜像。正文及 CTA contact sheets 位于 `/tmp/remix-p0-local.MiIO0b/full-contact.jpg`、`cta-contact.jpg`，逐格确认 Minecraft/我方 Peter-Stewie/我方字幕持续存在，无原整帧、旧 Peter、绿幕套娃、raw CTA 或 master-in-master。
- 第八批此时为 33 COMPLETED / 3 PROCESSING / 4 QUEUED / 0 FAILED / 0 PAUSED；三个活任务均保持秒级心跳。为避免活任务中部署，修复尚未发布，也没有启动第九批。

### 2026-08-04 04:40–04:46 UTC — 第八批 40/40 完整收口

- 第八批最终为 40 COMPLETED / 0 FAILED / 0 live / 0 PAUSED；五个来源各精确 8 份，累计 Remix 达到 449/520 COMPLETED，余 71 PAUSED。
- 从 jobs DB 与 artifact authority 独立复核 40 行：40/40 各自恰好 1 条 available、未 supersede 的 Remix artifact；真实文件存在且尺寸、source key、group/delivery root、semantic alias 全部一致，0 errors。artifact 落库延迟为 2.779–23.932 秒，中位数 12.701 秒。
- 五个来源各完整读取一份交付文件并计算 SHA-256，共 242,739,257 字节；五个内容哈希全部与 content-addressed 文件名一致。生产 web/video/production/exclusive worker、scheduler 与旧 release monitor 均 active，队列 idle。
- 人工逐张检查五来源 full + CTA 共 10 张联系表：Minecraft/我方字幕/Peter-Stewie 画布稳定，正文来源仅作为独立 B-roll 卡片；CTA 均为两段产品视频与一张 coupon 图，黄色 `peter_interviewcoder` 未镜像，没有旧 Peter、原片整帧、绿幕套娃、raw CTA 或 master-in-master。证据位于生产 `/data/parkourforge/runtime/ops/eighth-batch-final-visual/`，本地副本 `/tmp/remix-batch8-final-visual/`。

### 2026-08-04 04:46–04:50 UTC — 磁盘压力回收器部署前负载收口

- 只读验收发现新回收 timer 在当前约 22% 空闲磁盘上会立即触发；原实现每 5 分钟遍历全部 COMPLETED 行并把逐行详情写入 journal，若保守清理无法恢复到 30% 会形成无界扫描与巨型日志。
- 回收器改为每 tick 最多检查 200 个候选、最多记录 40 条逐行详情，并以原子持久游标按 SQLite rowid 轮转；不会因为最老的已清理/受保护行而永久饿死后续候选。每个候选仍在实际清理前实时调用 `job_dir_reclaim_verdict`，安全语义未放松。
- 新增有界 tick、详情截断与游标绕回回归；相关 82/82、video-worker 全套 796/796、compileall、shell syntax、release governance/systemd snapshot/deploy guard/finalizer/release-link 全部通过。第九批仍未启动，等待提交、正常部署与生产 smoke。
