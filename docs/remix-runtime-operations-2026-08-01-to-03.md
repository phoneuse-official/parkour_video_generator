# Remix 生产闭环运行日志（2026-08-01 至 2026-08-03）

本日志记录 Codex 接管期间的每次部署、真实任务、队列状态、产物验证、质量抽检、故障与修复。时间默认使用 UTC；生产主机为 `5.161.227.73`。

## 放量门槛

只有以下条件同时成立，才允许从单任务验证进入小批量，再进入批量：

1. 已知失败样本 `job_739be41c` 能走完终极无 B-roll 路径并成为 `COMPLETED`。
2. master 的变体铺开数量与目标精确相等，无重复波次、无漏铺；子任务不只入库，还必须真正开始渲染并产生文件。
3. 对成片做结构和人工画面抽检：主体、字幕、角色和硬广边界正确；硬广本身必须参与 remix，且变换后仍保留正确的品牌、优惠码和 CTA 语义，不能把原广告原封不动拼接回去；不含源字幕、源人物或错误背景泄漏。
4. 小批量完成率至少 90%，且不存在同一根因造成的系统性质量问题。
5. 部署锁、服务健康和磁盘水位正常；发现系统性失败时立即停止继续放量。

## 事件记录

### 2026-08-01 13:03 UTC — Codex 接管基线

- 活动版本：`b54985e51eb2a49a021e411558c725d405f04982`。
- 部署状态：`/opt/parkourforge-deploy-lock/active` 不存在，无部署进程；Claude 的发布已完成。
- 服务状态：web、video-worker、exclusive-worker、production-worker 均为 `active`。
- 真实复验：Claude 已于 13:00:10 UTC 重试 `job_739be41c`。
- 当前阶段：`PROCESSING / Subtitle Render / 97%`；终极无 B-roll 路径已报告剥离 28 个单元并进入交付，不再被旧 v7 尺子拒绝。
- 数据库总览：`COMPLETED=1884`、`FAILED=97`、`PROCESSING=1`，没有其他活动任务。
- 下一步：盯到 master 终态，验证最终文件与 v7 合同，再确认是否产生预期 fanout；未通过前不启动批量。

### 2026-08-01 13:04–13:08 UTC — Master 完成、fanout 通过；Codex 初始误判并暂停

- `job_739be41c` 于 13:04:59 UTC 成为 `COMPLETED`；最终文件为 1080×1920、30fps、31.695 秒、29,026,371 字节。
- v7 终极合同通过：`pass=true`、`overall_score=100`、0 issues；合成前视频在 22.566 秒前为纯绿，之后为完整官方 Interviewcoder 硬广。
- master 快照成功发布到 `runtime/video-worker/batch_masters/job_739be41c`，manifest v2 含完整 SHA-256/尺寸清单。
- `pf-auto-variants` 于 13:06:40 UTC 精确创建 65 行变体，3 行实际进入 `PROCESSING`，因此 fanout 数量和“确实开跑”两项通过。
- Codex 起初把最终硬广画面与官方原片不一致判断成“硬广丢失”，并开始写一个把官方原广告原样接回尾段的本地修复。该判断随后被操作员的产品设计澄清推翻：硬广必须与正文一起 remix，视觉不一致本来就是预期结果。
- 这段错误方向的代码从未提交、从未部署，收到澄清后已完整撤销。后续改用语义保真标准验证最终交付：广告确实进入 remix 输入；最终成片保留品牌、优惠码与 CTA；视觉、角色和背景完成 remix。
- 保护动作：13:08 UTC 对 65 个子任务执行批量暂停；64 个立即 `PAUSED`，1 个正处理中的任务等待停止点收敛。没有启动新的 master 或批次。
- 下一步：按更正后的标准抽检 master 和已完成变体；确认 Interview Peter 资产、硬广 CTA 语义与音画连续后恢复 64 个暂停变体。

### 2026-08-01 — 硬广设计语义正式更正

- 操作员明确要求：Interviewcoder remix 的 hard ad 也必须被 remix，禁止把 hard ad 完全不变地直接接在成片后面。
- 新验收标准：输入链必须包含指定 hard ad；最终硬广区间必须发生视觉变换；同时 `Interviewcoder`、`INTERVIEWPETER20`、`20%` 等关键事实/CTA 不得丢失或篡改；Peter 必须使用 Interview Peter 资产。
- 13:08 的暂停属于误判后的保护动作，不是生产故障。65 个变体中 1 个已在暂停竞态中完成，64 个保持 `PAUSED`，等待按新标准抽检后恢复。

### 2026-08-01 13:12–13:22 UTC — 首个变体交付与新标准抽检

- 暂停竞态中的 `job_739be41c_v19_948f5f` 已成为 `COMPLETED`；数据库确认 master 与该变体均使用 `selected_character_ids=["stewie_clean","peter_interviewcoder"]` 和 `hard_ad_id=ad_c0594f3c`。
- worker 工作目录随后被外部 `pf-janitor` 删除。初看像产物丢失，进一步核对确认交付文件已先以内容寻址方式保存到 `generated/history/remix-artifacts/54531d….mp4`，大小 30,734,975 字节、时长 32.491 秒，artifact 状态 `available`。这是预期的工作目录回收，不是交付丢失。
- 抽检最终硬广区间（约 22.6–31.5 秒）：画面已经完成 Minecraft 背景、Interview Peter/Stewie 角色、字幕和素材切片的 remix；不是原广告直接拼接。字幕轨完整保留 `INTERVIEW CODER`、`HACKERRANK`、`DSA PROBLEMS`、`INTERVIEW PETER 20`、`20% OFF`，CTA 语义未丢失。
- 结论：当前 master→variant 的 hard-ad 行为符合操作员澄清后的标准，可以恢复剩余 64 个变体继续验证波次完成率与交付留存。

### 2026-08-01 13:23 UTC — 恢复首个 65-variant 验证波次

- 对 `job_739be41c` 下 64 个 `PAUSED` 子任务执行一次 `batch-action start`：`changed=64`、`skipped=0`、`missing=0`。
- 恢复后精确状态：`COMPLETED=1`、`PROCESSING=3`、`QUEUED=61`，总数仍为 65，无重复 fanout。
- 本波次继续作为放量闸门；完成率达到至少 90%、artifact 可用且抽检无共同质量缺陷前，不启动新的 8 个 master 或 120+120 专属批。

### 2026-08-01 13:26–13:28 UTC — 波次持续推进，第二份成片抽检通过

- 运行健康：活动 release 仍为 `b54985e`，部署锁不存在，web/video-worker/exclusive-worker/production-worker/pf-auto-variants 均为 `active`；磁盘 225GB 中剩余 64GB（使用率 71%）。
- 波次从 `1/65` 推进到 `2/65`，无失败；新完成 `job_739be41c_v1_6ff0bc` 已保存为可用内容寻址 artifact，26,015,918 字节、32.098 秒。
- 第二份独立画面抽检再次确认：硬广不是原片直连，Minecraft、字幕、Interview Peter/Stewie 与素材切片均参与 remix；`INTERVIEW CODER`、`HACKERRANK`、`INTERVIEWPETER20`、`20% OFF` 可见，未发现共同 CTA 丢失。
- 65 个子任务的资产全量核对：`hard_ad_id=ad_c0594f3c` 为 65/65；Peter 全部是 `peter_interviewcoder`，仅 Stewie 皮肤按变体轮换。

### 2026-08-01 13:29–13:47 UTC — 10/65 零失败；尾帧 `FOLLOW` 疑点证伪

- 有界监测记录到波次稳定从 `2/65` 推进至 `10/65`；始终保持 3 个并发，当前 52 个排队，失败为 0。前 10 个完成任务均有大小匹配、状态 `available` 的内容寻址 artifact。
- 从不同 Stewie 皮肤抽取 v2/v4/v6 三份最终硬广尾段，视觉均完成 remix，Interview Peter 和品牌/优惠码/20% CTA 保持一致。
- 三份在约 31 秒都出现 `FOLLOW`，一度按潜在 creator end-card 共同泄漏调查。逐帧读取官方 `/runtime/video-worker/hard_ads/ad_c0594f3c_Interviewcoder-CTA.mov` 后确认：官方广告最后约 0.7 秒本身就是 `OFF. FOLLOW`，与最终成片一致；这不是源作者污染，也不是新增回归。
- 来源准备（未下单）：现有目录无未使用的 ≤60 秒源，但有 10 条未使用的 60–90 秒合规源。其中 3 条是跨账号同主题复刻；计划只保留最高指标的一条，剩余正好 8 个独立选题，避免为了数量制造重复内容。

### 2026-08-01 13:47–13:51 UTC — 为 8 个 master 补上声明式原子 fanout

- 发现正式 completion handler 已支持按 `batch_variant_target` 立即、幂等、原子补足目标变体，但 `/api/jobs` 之前没有写入这个字段的入口；生产因而依赖 VPS 临时 `pf-auto-variants` 轮询器，后者还会每三分钟对两个历史 blocked master 产生 409 噪声。
- 本地新增 `batchVariantTarget` 创建合同：仅允许单个 growth master 声明 0–100；目标随 master 在同一 INSERT 边界持久化。后续 8 个 master 将声明 65，完成时在正式链路立即 fanout，轮询器仅作为幂等后备。
- 验证：相关创建/数据库/原子 fanout 测试 73/73；video-worker 全套 700/700；web TypeScript 检查通过。改动尚未部署，必须等当前 65 波次无活动任务后走正常发布流程。
- 同期生产推进至 `COMPLETED=12`、`PROCESSING=3`、`QUEUED=50`、`FAILED=0`；12/12 artifact 文件存在且大小匹配。

### 2026-08-01 13:51–13:54 UTC — 发布前对抗检查拦住 hard-ad 继承漏洞

- 在部署前沿 completion→fanout 实际调用链复核，发现声明式 handler 原本只构造 `BatchVariantsRequest(count=65)`；空 `hardAdId` 会被批量接口解释为“移除 parent 广告”，可能生成无 hard-ad 的 65 个变体。
- 该问题只存在于尚未部署的本地新路径，生产上的当前波次由旧轮询器显式传入 `ad_c0594f3c`，未受影响。
- 修复为 completion 从 parent 行显式继承 `hard_ad_id`、完整角色 ID、字幕模板与位置；测试同时断言 `peter_interviewcoder` 和 hard ad 进入正式 fanout 请求。相关 73/73、worker 全套 700/700 再次通过。
- 同期生产 `COMPLETED=14`、`PROCESSING=3`、`QUEUED=48`、`FAILED=0`；14/14 artifact 存在且大小匹配。

### 2026-08-01 13:54–15:41 UTC — 首个 65-variant 波次完整通过

- 持续有界监测记录到 `25/65`、`40/65`、`50/65`、`59/65` 和最终 `65/65`；全程并发 3，最终 `COMPLETED=65`、`FAILED=0`、无排队或处理中任务，完成率 100%。
- 65/65 内容寻址 artifact 均为 `available`，文件存在且大小匹配，总计约 1.83GB；65/65 使用 `ad_c0594f3c`，Peter 资产全部包含 `peter_interviewcoder`。
- 多次 2–3 分钟无完成计数变化均通过 phase、updated_at、ffmpeg CPU/进程确认是字幕编码或 Packaging，未发生静默卡死。
- 该波次满足并超过 90% 放量闸门，且多皮肤 hard-ad 抽检没有共同质量缺陷。

### 2026-08-01 15:41–15:46 UTC — 部署 `ce75863` 并启动 1+7 canary

- 发布前确认：HEAD/origin/Vercel current SHA 均为 `ce75863a4dc22c0ef7fef144920e1fe7c67c7376`，生产所有 lane 无活动任务，无部署锁，四个核心服务健康。
- 通过 `scripts/deploy-vps.sh` 正常流程发布；1201 个跟踪文件 staging、依赖锁、Next.js build、TypeScript、nginx、原子激活与 smoke 全过。两份离机 SQLite 备份已验证：pre-build `20260801T154149Z-f9da112e`、pre-activation `20260801T154353Z-1632486c`。
- 活动 release 已切换到 `ce75863`。创建首个真实声明式 fanout canary `job_57545b72`（来源 `instagram:DUAcGa8Aacr`，62.8 秒）：数据库/API 立即确认 `batchVariantTarget=65`、`hardAdId=ad_c0594f3c`、角色为 `stewie_clean+peter_interviewcoder`，任务已进入 `PROCESSING`。
- 放量采用 1+7：该 canary 完成并由正式 completion handler 精确产生 65 个子任务、继承正确资产且至少一个真渲染后，才原子创建剩余 7 个独立来源 master。

### 2026-08-01 15:46–16:26 UTC — Canary 触发终极降级后被 keep 采样器误杀

- `job_57545b72` 依次完成 v4、v5 repair、dense audit，并进入 v7 终极无 B-roll 路径；v7 真实 QA 为 `pass=true`、`overall_score=100`、0 issues，gate 同意交付且报告剥离 32 个单元。
- 任务随后在 worker 二次确定性验证失败：`every sampled keep region is green (62.8s=1.000, 72.0s=1.000)`。fail-closed 正常工作，master 为 `FAILED`，0 个变体被 fanout；剩余 7 个 master 未启动。
- 逐帧复核证明 hard ad 本体正常：v7 视频 30fps、2159 帧、71.9667 秒；`62.815s` 恰为源片/广告交界的最后一帧绿幕，`62.85s` 起广告区绿幕比率为 0；`71.966s` 是不可解码的 EOF 标记。旧验证器只采 plan 行的起点，恰好采中了前一帧与 EOF，属于确定性边界误报，不是内容缺失。

### 2026-08-01 16:26 UTC — keep 区间内部采样修复完成，待发布

- `validate_case_only_not_empty` 改为按 plan action 的真实可渲染区间取内部帧；过渡点不再取行起点，零时长 EOF marker 不参与采样。真实全绿区间仍返回硬失败。
- 新增合成回归：边界帧为绿、区间内部为真实内容、末行是 EOF marker 时必须通过；原有“所有 keep 都为绿”攻击仍被拦截。
- 对生产失败现场的原始 v7 plan/video 直接用新代码回放：通过，采样证据 `62.9s=0.000`。
- 验证：video-worker `701/701`、Python compileall、web TypeScript 全过。下一步是提交、正常部署、重试同一个 canary；完成前继续禁止启动剩余 7 个。
- hard-ad 语义再次确认：growth 链路先把广告放进 remix 输入；若缺失会 fail closed，禁止事后原样拼接。最终 master/variant 仍需用成片尾段对官方广告做差异量化，并确认 `peter_interviewcoder`、品牌与 CTA 语义。
