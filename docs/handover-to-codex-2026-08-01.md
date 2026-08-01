# 交接给 Codex — 全权负责期(2026-08-01 起两天)

操作员把接下来两天的**部署、修复、试验、优化、迭代**全部交给 Codex。这份是
交接现场:线上到底是什么状态、我手上那件事做到哪一步、怎么操作这套系统、
以及哪些坑是用产能换回来的。

背景和四天工程史见 `docs/status-report-2026-08-01.md`(叙事)和
`docs/runtime-metrics-2026-08-01.md`(量化指标)。这份只讲**接手需要的**。

---

## 1. 线上现状(交接时刻)

- **VPS release**:`b54985e`,冒烟通过。Vercel 同版。
- **服务**:`parkourforge-video-worker` / `parkourforge-exclusive-worker` /
  `parkourforge-web` / `pf-auto-variants` 全部 active。四天内进程崩溃重启 **0 次**。
- **磁盘**:71%(66G 空闲)。清理闸口在 82%。
- **队列**:除下面那个验证任务外为空。

### 开关(`/opt/parkourforge/.env.local`,主机文件优先于 runtime.env)

```
CODEX_EXCLUSIVE_WORKERS=3              # 专属队列并发,0=关闭该通道
PARKOURFORGE_TOPIC_CARDS=1             # 新闻选题卡:开
PARKOURFORGE_NEWS_RATIO_CLUELY=0.3     # 30% 新闻驱动,其余走常青语料
PARKOURFORGE_NEWS_RATIO_DAPITAL=0.3
PARKOURFORGE_DIVERSIFY_OPENING=1       # 开场帧确定性差异化
PARKOURFORGE_PHASH_SWEEP=1             # 成片开场帧指纹
PARKOURFORGE_AUTO_ATTRIBUTION=1        # 缩略图↔成片自动归因
PROVEN_TEMPORAL_REGION_TRACKING=shadow # 时序追踪只观测不生效
PARKOURFORGE_SKIP_FINAL_GATE=1         # 速度模式(操作员 7/19 决定,QA 放宽)
OPERATOR_AUTH_SECRET=<66 字符>          # topic authority 的 HMAC 签名,缺了新闻脚本 fail closed
```

---

## 2. 我手上这件事做到哪一步(**请先接管这个**)

**E2E 验证进行中**:`job_739be41c` 在 `b54985e` 上重试。

这是那个"11 处漏点、修复预算耗尽、判死"的代表性 remix master。它是整个
终极降级链路的验收用例 —— 用它而不是新源,是因为干净的源根本走不到降级路径,
测了等于没测。

### 结果:**通过**(2026-08-01 13:08 UTC)

三条标准全中,`b54985e` 的终极降级 + 原子 fanout 在生产上跑通了:

- master `COMPLETED`(13:06),变体**恰好 65 个**,其中 1 个已进入渲染。
- 降级逐项核实:`applied=True`、`stripped_units=28`、`strip_source=selected`、
  `terminal_no_broll_delivery=True`、**`forced_delivery=False`**(是正当的终极
  交付,不是强制放行)。
- 成片 29.0MB / 31.7s / 音频真实(mean -17.7 dB,非静音)。
- 旧的 `pass=false` v7 QA 缓存没有被重用 → QA 合同版本作废机制确认生效。

这条源正是三轮前"11 处漏点、预算耗尽、判死"的那个。**remix 停线的理由已经
消除**,可以开批量(先补源目录)。

### 两件接手时要知道的事

1. **13:08:31 有一次 `batch-action` 把刚铺出的 64 个变体全部暂停了**
   (phase = `Paused by user`,发生在 fanout 完成后约 20 秒,不是我操作的)。
   如果是你为自己的动作清队列,忽略;否则需要查来源。恢复:对这 64 个发
   `batch-action` 的 `start`。
2. **VPS 上有一个仓库之外的常驻磁盘清理器 `pf-janitor`**
   (`/root/claude-batch/janitor.py`,每 5 分钟一轮,会 drop/prune 目录,日志在
   `/tmp/janitor.log`)。它就是快照方案要防的那类 janitor —— 硬链接快照已经让
   它删工作目录也不影响铺片,但它的存在和位置值得知道。

**通过标准(三条全中才算,不要放宽)**:

1. master 变成 `COMPLETED`
2. **变体行数 = 65**(不是 >0 —— 原子化 fanout 是全成或全不成,64 个是 bug 不是部分成功)
3. **至少 1 个变体真的在渲染**(只有数据库行不算;上次的坑正是"完成了但铺不出去")

**隐性检查点**:重试前那份 12:04 写的 `pass=false` 的旧 v7 QA 缓存**还在盘上**。
它没有被重用(否则会立刻重蹈覆辙),说明 QA 合同版本号的作废机制真的工作了。

盯它的脚本:本机 `watch-e2e-strict.sh`(scratchpad,会随会话消失)。你可以直接查:

```bash
ssh -i ~/.ssh/hetzner_parkour_worker root@5.161.227.73 'python3 -c "
import sqlite3
c=sqlite3.connect(\"file:/data/parkourforge/runtime/video-worker/codex_video.sqlite?mode=ro\",uri=True)
print(c.execute(\"select status, phase, progress from jobs where id=@J\".replace(\"@J\",\"'\''job_739be41c'\''\")).fetchone())
print(\"variants:\", c.execute(\"select count(*) from jobs where parent_job_id='\''job_739be41c'\''\").fetchone()[0])
"'
```

**通过之后**:remix 可以开批量。但注意 **源目录里已经没有未使用的源了**
(`make-masters.py` 返回"可用新源: 0"),要先补货 —— 走自动检索,或从
`remix_source_catalog` 里放宽时长/使用过的条件。

**不通过**:拿完整证据链定位,不要放宽通过标准。前三轮失败(互锁、硬广被绿掉、
QA 用错尺子)全部是靠"拿真实报告回放"抓到的,单元测试一个都没抓到。

---

## 3. 操作手册(接手就能用)

### 部署

```bash
cd "/Users/abdullaababakre/Documents/Minecraft parkour/parkour_video_generator"
bash scripts/deploy-vps.sh
```

要求 HEAD == origin/main == Vercel 的 SHA,且**生产队列必须空闲**(守卫会拒)。
约 7-10 分钟:构建 → 原子软链切换 → 冒烟 → 备份。失败自动回滚。

**部署前必须等 Vercel 上到同一个 SHA**,否则守卫直接拒:

```bash
curl -s https://parkour-video-generator.vercel.app/api/health/version | grep -oE '"sha":"[a-f0-9]{7}'
```

**陷阱**:暂停的 remix 行不挡部署,但**正在渲染的会**。我犯过的错:在有 remix
在跑时开部署窗口,结果一个 master 的子进程引用的 release 目录被后续部署清理,
渲染中途路径消失(`job_05c181ae`)。开窗前确认 `PROCESSING = 0`。

### 下单

**专属客户(exclusive)** — `count` 是**成品数**不是尝试数,失败自动补位:

```bash
ssh -i ~/.ssh/hetzner_parkour_worker root@5.161.227.73 '
TOKEN=$(PID=$(systemctl show parkourforge-web -p MainPID --value); tr "\0" "\n" < /proc/$PID/environ | grep "^WORKER_PROXY_TOKEN=" | cut -d= -f2-)
curl -s -X POST -H "X-ParkourForge-Worker-Proxy-Token: $TOKEN" -H "Content-Type: application/json" \
  -d "{\"companyId\":\"cluely\",\"count\":20,\"requestKey\":\"<唯一键>\"}" \
  http://localhost:8789/api/exclusive/jobs'
```

熔断:2×target 次尝试上限,20 个终态样本后失败率 50% 熔断。**熔断后的批次不能
原地复活,要用新 requestKey 下新单。**

**Remix master**:VPS 上有 `/root/make-masters.py <token> <数量>`,从
`remix_source_catalog` 挑未用过的源建 master。完成后 `pf-auto-variants` 守护
(每 3 分钟一轮)自动铺 65 个变体。

### 常用查询

VPS 上有几个我留下的脚本,可直接跑:

- `/root/status.py` — 队列、master 变体进度、今日完成、单元状态
- `/root/metrics.py` — 全景量化指标(日产出/失败率/失败分类/goal 达成/库健康)
- `/root/overnight-tick.py` — 单次快照 + 有界自动重试失败任务
- `/root/quota-recovery.py` — 中转配额恢复守护(探测→重置重试计数→复活→退出)
- `/root/reclaim_render_space.py`(仓库 `scripts/`)— **唯一允许的成片回收方式**

### 磁盘紧张时

**绝对不要手动 `rm` `/data/parkourforge/generated/renders`。** 用:

```bash
python3 /root/reclaim_render_space.py --target-free-gb 40 --dry-run   # 先看
```

分层严格:已被替代 → 已交付(有下载回执且超 7 天)→ **停**(未交付的活片拒删,
只报还差多少)。7/22 一次手动回收删掉 **154 支未交付成片**,成片库按行数报
"批次完成"所以 9 天没人发现。

---

## 4. 用产能换来的坑(别再踩)

1. **门禁类改动上线必须先跑一小批**。broll 新门禁上线后我直接开 4 个 master,
   5/7 失败,净产出 2 支(预期 ~460)。现在的规矩:先 10 支试水看通过率。
2. **单元测试全绿 ≠ 能用**。这四天最有价值的发现全部来自"拿真实数据实弹跑":
   618 个单测没抓到的省略/复审互锁,是一条真实 E2E 暴露的;0/9 选题卡没被用上,
   是查生产日志发现的;三条内容底线被打穿,是对抗评审构造具体攻击串实测出来的;
   硬广被绿掉、v7 用错 QA 尺子,都是回放真实报告抓到的。
3. **"把限制都删掉"要分清两种门**:误伤真内容的机械门(该删)和防止内容自己
   塌掉的底线(该留)。删完必须实测底线还在 —— 我第一次删过头,三条底线全被打穿。
4. **中转配额没有余额告警**。24 小时内两次断供,烧掉 91 个任务(全部发生在付费
   之前,零成本,熔断器正确开闸)。**这是当前 ROI 最高的待办:57% 的历史失败
   源自这一个运营缺口,零代码工作量。**
5. **systemd `OnUnitInactiveSec` 型 timer 会静默死透**。一次 tick 崩溃后永不再
   触发,调度链死了 40 小时没人发现(exclusive 直写入库把故障掩盖了)。已加
   `OnActiveSec` 自愈。看到"某个定期任务好像没在跑"先查这个。
6. **`.local` 是符号链接**,而加固读取器用 `O_NOFOLLOW` 拒绝符号链接 —— 配置时
   必须解析成真实路径,否则每个任务认领即挂。

---

## 5. 待办(按 ROI 排序)

| 项 | 状态 | 备注 |
|---|---|---|
| **中转余额告警/自动充值** | 未做 | 最高 ROI,零代码 |
| E2E 通过后开 remix 批量 | 阻塞中 | 需先补源目录(已无未用源) |
| **新闻路线仍未跑通** | 调查中 | `22b2e51` 后试水 10 支,完成的仍是常青(0 支新闻驱动),失败全是脚本审稿未过。需要查审稿拒绝的具体理由 |
| 标题系统重做 | 未做 | 现在标题模板化 + 带品牌前缀,是首池 300 播放天花板的嫌疑之一。破池的那支 7462 恰恰是洞察先行无品牌前缀 |
| pg_cron 打分启用 | 未启用 | 等归因数据攒够 |
| 时序追踪升灰度 | shadow | 等 30 条真实回放指标 |
| 旧批次层退役 | 共存中 | 等新队列稳定几天 |
| 7/22 误删的 154 支 | 待抽查 | 需人工确认哪些没发出去过 |

---

## 6. 交接后的日志约定

操作员要求:**每次部署开始/结束、监测结果、发现的问题,都写进日志**。建议
沿用这个目录的惯例,按天追加到 `docs/ops-log-<日期>.md`,每条记:时刻、动作、
结果、下一步。这样操作员醒来读一个文件就能补上全部上下文。
