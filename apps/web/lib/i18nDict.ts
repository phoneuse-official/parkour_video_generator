/**
 * 中文 dictionary for the lightweight UI i18n layer (see lib/i18n.tsx).
 *
 * Keys ARE the English source strings used in `t("...")` calls, so any string
 * missing here degrades gracefully to English. `{var}` placeholders are
 * interpolated by `t()` and must be kept verbatim in translations.
 *
 * Technical terms (Remix, B-roll, MP4, URL, CTA, Studio, Hard Ad, Peter,
 * Twelve Labs, worker, Daily100) intentionally stay in English inside the
 * Chinese sentences.
 */
export const ZH_DICT: Record<string, string> = {
  // --- Sidebar / dashboard nav ---
  Dashboard: "指挥台",
  Command: "指挥台",
  Readiness: "就绪状态",
  Create: "创建",
  "Script or remix": "脚本或 Remix",
  Ideas: "灵感",
  "Source angles": "选题角度",
  Production: "生产",
  Daily100: "Daily100",
  Library: "成片库",
  "Review and export": "审阅与导出",
  Settings: "设置",
  Diagnostics: "诊断",
  "New Project": "新建项目",
  "Light Mode": "浅色模式",
  "Dark Mode": "深色模式",
  "UI language": "界面语言",
  Creator: "创建者",

  // --- Create page header and tabs ---
  "Collect the source first. Studio handles script variants, previews, and MP4 export.":
    "先收集源素材。Studio 会处理脚本变体、预览和 MP4 导出。",
  "Turn source videos into remixed variants with new backgrounds, characters, and subtitles.":
    "把源视频变成带全新背景、角色和字幕的 remix 变体。",
  "Batch production lanes for exclusive clients, driven by brand playbooks.":
    "由品牌 playbook 驱动的专属客户批量生产通道。",
  "Video generation mode": "视频生成模式",
  Remix: "Remix",
  "Script or URL": "脚本或 URL",
  Exclusive: "专属客户",
  "Source-video remix": "源视频 Remix",

  // --- Script intake panel (headings only) ---
  "Script short": "脚本短视频",
  "1. Add the source": "1. 添加源素材",
  "Choose a URL, idea, or finished script. Studio will turn it into a clean cut and a directed B-roll cut.":
    "选择 URL、灵感或成稿脚本。Studio 会把它做成干净版剪辑和带导演 B-roll 的剪辑。",
  "2. Video options": "2. 视频选项",

  // --- Exclusive client panel (headings only) ---
  "Exclusive client videos": "专属客户视频",
  "Exclusive client studio": "专属客户工作室",
  "Dedicated production lanes for clients that need custom script libraries, asset rules, B-roll planning, voice pacing, music/SFX, CTA handling, and output conventions.":
    "为需要自定义脚本库、素材规则、B-roll 规划、配音节奏、音乐/音效、CTA 处理和输出规范的客户提供的专属生产通道。",

  // --- Remix panel: day/group/job status labels ---
  Today: "今天",
  Yesterday: "昨天",
  "Unknown date": "未知日期",
  "No timestamp": "无时间戳",
  Failed: "失败",
  Running: "进行中",
  Complete: "已完成",
  Queued: "排队中",
  Idle: "空闲",
  Done: "完成",
  "Running {p}%": "进行中 {p}%",
  "Main remix": "主 remix",
  "Variant {n}": "变体 {n}",
  "Variant {n}: {status}": "变体 {n}：{status}",
  "{title} variant status map": "{title} 变体状态图",

  // --- Remix panel: section 1 (source) ---
  "1. Add source video": "1. 添加源视频",
  "Paste a source video URL or upload an MP4. Selected sources will become remix projects.":
    "粘贴源视频 URL 或上传 MP4。选中的源视频将成为 remix 项目。",
  "Instagram reel, profile, or direct video URL": "Instagram Reel、主页或视频直链 URL",
  "Load URL": "加载 URL",
  "Loading...": "加载中...",
  "Upload MP4": "上传 MP4",
  "Uploading...": "上传中...",
  "Add a URL or upload a short MP4.": "添加 URL 或上传一段短 MP4。",

  // --- Remix panel: section 3 (characters) ---
  "3. Choose characters": "3. 选择角色",
  "Select one left track and one Peter appearance for this remix batch.":
    "为本批 remix 选择一个左侧角色和一个 Peter 形象。",
  "1 source selected": "已选 1 个源视频",
  "{n} sources selected": "已选 {n} 个源视频",
  "Left track": "左侧角色",
  "Peter appearance": "Peter 形象",
  "1 option": "1 个选项",
  "{n} options": "{n} 个选项",

  // --- Remix panel: section 2 (output settings) ---
  "2. Output settings": "2. 输出设置",
  "Subtitle template": "字幕模板",
  "Subtitle placement": "字幕位置",
  "Character-safe middle subtitles": "避开角色的中部字幕",
  "Character-safe bottom subtitles": "避开角色的底部字幕",
  "Upper center subtitles": "上方居中字幕",
  "No subtitles": "无字幕",
  "Output mode": "输出模式",
  Growth: "涨粉",
  "Soft Ad": "软广",
  "Product brief": "产品简报",
  "Product name": "产品名称",
  "Product URL": "产品 URL",
  "Product summary": "产品摘要",
  "Target audience": "目标受众",
  CTA: "CTA",
  "What the product helps with, in one practical sentence.":
    "用一句实际的话说明这个产品能帮什么忙。",
  "Software engineers preparing interviews": "正在准备面试的软件工程师",
  "Comment VC and I will send you the link.": "评论 VC，我会把链接发给你。",
  "Product name plus a summary or URL are required.": "需要产品名称，外加摘要或 URL。",
  "Variant mix": "变体组合",
  Balanced: "均衡",
  "Same settings": "沿用相同设置",
  "Tail Hard Ad": "片尾 Hard Ad",
  "No Ad": "无广告",
  "Keep the remix variant only": "仅保留 remix 变体",
  "Upload hard ads in Settings to include them in the remix source.":
    "在“设置”中上传 hard ad 后即可加入 remix 素材。",
  "Variants per source": "每个源视频的变体数",
  "{n} total": "共 {n} 个",
  "Remix setup ready": "Remix 配置就绪",
  "Remix setup needs attention": "Remix 配置需要处理",
  OK: "通过",
  FIX: "修复",
  "Queueing...": "排队中...",
  "Generate 1 remix video": "生成 1 个 remix 视频",
  "Generate {n} remix videos": "生成 {n} 个 remix 视频",
  "Generate remix videos": "生成 remix 视频",

  // --- Remix panel: section 4 (preview and export) ---
  "4. Preview and export": "4. 预览与导出",
  "Completed remixes show preview and download controls here.":
    "完成的 remix 会在这里显示预览和下载控件。",
  "Select all": "全选",
  "Clear selection": "清除选择",
  "Pausing...": "暂停中...",
  "Pause selected": "暂停所选",
  "Starting...": "启动中...",
  "Start selected": "启动所选",
  "Delete selected": "删除所选",
  Refresh: "刷新",
  "1 folder": "1 个文件夹",
  "{n} folders": "{n} 个文件夹",
  "1 item": "1 个条目",
  "{n} items": "{n} 个条目",
  "{n} completed": "{n} 个已完成",
  "{n} running": "{n} 个进行中",
  "{n} queued": "{n} 个排队中",
  "{n} failed": "{n} 个失败",
  "Parent {n}": "父级 {n}",
  "Parent folder name": "父级文件夹名称",
  "Save parent name": "保存父级名称",
  "Cancel parent rename": "取消重命名",
  "Rename {title}": "重命名 {title}",
  "Rename parent": "重命名父级",
  "1 variant": "1 个变体",
  "{n} variants": "{n} 个变体",
  "{selected}/{total} selected": "已选 {selected}/{total}",
  "Cleaning...": "清理中...",
  "Clean cache": "清理缓存",
  "Preparing...": "准备中...",
  "Download folder": "下载文件夹",
  "Hide {n} queued variants": "隐藏 {n} 个排队变体",
  "Show {n} queued variants": "显示 {n} 个排队变体",
  "Generate a remix to see progress, preview, and download controls here.":
    "生成一个 remix 后，这里会显示进度、预览和下载控件。",
  "Collapse {title}": "折叠 {title}",
  "Expand {title}": "展开 {title}",
  "Select {title}": "选择 {title}",

  // --- Remix panel: job rows ---
  Preview: "预览",
  Download: "下载",
  "Create variants": "创建变体",
  "More actions": "更多操作",
  "More actions for {title}": "{title} 的更多操作",
  Stop: "停止",
  Retry: "重试",
  "Fix segments": "修复片段",
  Delete: "删除",
  "Hide details": "隐藏详情",
  "Show details": "显示详情",

  // --- Remix panel: dialogs ---
  "Close create variants": "关闭创建变体",
  "Variant count": "变体数量",
  Cancel: "取消",
  "Preview remix output": "预览 remix 成片",
  "Close preview": "关闭预览",

  // --- Remix panel: disabled-action reasons ---
  "Wait for the current Remix action to finish.": "请等待当前 Remix 操作完成。",
  "Paste a source video URL before loading.": "加载前请先粘贴源视频 URL。",
  "Load or upload at least one source video before generating remix videos.":
    "生成 remix 视频前，请至少加载或上传一个源视频。",
  "Choose both character tracks before generating remix videos.":
    "生成 remix 视频前，请先选好两条角色轨道。",
  "Complete the ad brief before generating remix videos.":
    "生成 remix 视频前，请先填写广告简报。",
  "No Remix jobs are available to select yet.": "暂时没有可选择的 Remix 任务。",
  "Select queued or processing Remix jobs before pausing.":
    "暂停前请先选择排队中或进行中的 Remix 任务。",
  "Select failed or queued Remix jobs before starting them.":
    "启动前请先选择失败或排队中的 Remix 任务。",
  "Select completed, failed, queued, or stopped Remix jobs before deleting.":
    "删除前请先选择已完成、失败、排队中或已停止的 Remix 任务。",

  // --- Remix panel: statuses, toasts, confirms ---
  "Loaded 1 rendered video from Studio.": "已从 Studio 加载 1 个渲染视频。",
  "Loaded {n} rendered videos from Studio.": "已从 Studio 加载 {n} 个渲染视频。",
  "Studio render loaded for Remix variants.": "已加载 Studio 渲染结果，可用于 Remix 变体。",
  "Loading source video...": "正在加载源视频...",
  "No source videos were found for that URL.": "该 URL 未找到任何源视频。",
  "Loaded 1 source video.": "已加载 1 个源视频。",
  "Loaded {n} source videos.": "已加载 {n} 个源视频。",
  "Found 1 source video": "找到 1 个源视频",
  "Found {n} source videos": "找到 {n} 个源视频",
  "Uploading {name}...": "正在上传 {name}...",
  "Upload finished, but no source video was returned.": "上传已完成，但没有返回源视频。",
  "Uploaded 1 local video from {name}.": "已从 {name} 上传 1 个本地视频。",
  "Uploaded {n} local videos from {name}.": "已从 {name} 上传 {n} 个本地视频。",
  "Uploaded {name}": "已上传 {name}",
  "Select at least one source video and one Peter appearance.":
    "请至少选择一个源视频和一个 Peter 形象。",
  "Remix setup needs attention before queueing.": "排队前需要先处理 Remix 配置问题。",
  "Queued 1 remix video.": "已排队 1 个 remix 视频。",
  "Queued {n} remix videos.": "已排队 {n} 个 remix 视频。",
  'Delete "{title}"?\n\nThis removes the worker job record and cannot be undone.':
    "删除“{title}”？\n\n这会移除 worker 任务记录，且无法撤销。",
  'Stop "{title}"?\n\nThis pauses the active Remix worker job and may leave partial working files in place.':
    "停止“{title}”？\n\n这会暂停正在运行的 Remix worker 任务，可能会留下部分工作文件。",
  "Delete 1 selected job?": "删除选中的 1 个任务？",
  "Delete {n} selected jobs?": "删除选中的 {n} 个任务？",
  "Deleted 1 job.": "已删除 1 个任务。",
  "Deleted {n} jobs.": "已删除 {n} 个任务。",
  "1 processing job skipped{reason}.": "已跳过 1 个进行中的任务{reason}。",
  "{n} processing jobs skipped{reason}.": "已跳过 {n} 个进行中的任务{reason}。",
  "Pause 1 selected active job?": "暂停选中的 1 个进行中任务？",
  "Pause {n} selected active jobs?": "暂停选中的 {n} 个进行中任务？",
  "Paused 1 job.": "已暂停 1 个任务。",
  "Paused {n} jobs.": "已暂停 {n} 个任务。",
  "Started 1 job.": "已启动 1 个任务。",
  "Started {n} jobs.": "已启动 {n} 个任务。",
  "1 selected job skipped{reason}.": "已跳过 1 个选中任务{reason}。",
  "{n} selected jobs skipped{reason}.": "已跳过 {n} 个选中任务{reason}。",
  "Parent name cannot be empty.": "父级名称不能为空。",
  "Renamed parent for 1 job.": "已为 1 个任务重命名父级。",
  "Renamed parent for {n} jobs.": "已为 {n} 个任务重命名父级。",
  "Pick one left track and one Peter appearance.": "请选择一个左侧角色和一个 Peter 形象。",
  "Queued 1 variant.": "已排队 1 个变体。",
  "Queued {n} variants.": "已排队 {n} 个变体。",
  "Preparing download: {filename}": "正在准备下载：{filename}",
  'Clean intermediate/cache files for "{label}"?\n\nDownloadable MP4 files will be kept. Main remixes keep the minimum files needed for creating variants.':
    "清理“{label}”的中间/缓存文件？\n\n可下载的 MP4 文件会保留。主 remix 会保留创建变体所需的最少文件。",
  "Cleaned 1 job: {bytes} removed.": "已清理 1 个任务：释放 {bytes}。",
  "Cleaned {n} jobs: {bytes} removed.": "已清理 {n} 个任务：释放 {bytes}。",
  "No cache files needed cleanup for {label}.": "{label} 没有需要清理的缓存文件。",
  "1 small cache file removed.": "已移除 1 个小缓存文件。",
  "{n} small cache files removed.": "已移除 {n} 个小缓存文件。",
  "Cleanup skipped 1 job: {error}": "清理时跳过了 1 个任务：{error}",
  "Cleanup skipped {n} jobs: {error}": "清理时跳过了 {n} 个任务：{error}",

  // --- Command Center ---
  "Command Center": "指挥台",
  "Remix worker jobs, Daily100 readiness, local renders, storage pressure, and the next useful action.":
    "查看 Remix worker 任务、Daily100 就绪状态、本地渲染、存储压力和下一步操作。",
  "Web app": "Web 应用",
  "Remix video worker": "Remix 视频 worker",
  "Provider keys": "服务密钥",
  online: "在线",
  offline: "离线",
  review: "待检查",
  Online: "在线",
  Offline: "离线",
  Review: "待检查",
  "{configured}/{total} configured": "已配置 {configured}/{total}",
  "Live worker": "实时 worker",
  "Remix worker jobs": "Remix worker 任务",
  "Counts source-video remix jobs from the Python video worker queue.":
    "统计 Python 视频 worker 队列里的源视频 Remix 任务。",
  "Batch runner": "批量运行器",
  "Daily100 run": "Daily100 运行",
  "Tracks the separate Daily100 orchestrator and its production workers.":
    "跟踪独立的 Daily100 编排器和生产 worker。",
  "Output library": "输出库",
  "Disk renders": "磁盘渲染",
  "Scans completed MP4 files already written to local storage.":
    "扫描已经写入本地存储的已完成 MP4 文件。",
  "Next Actions": "下一步",
  "Start a project": "开始项目",
  "Choose a script seed or upload a source video.": "选择脚本种子或上传源视频。",
  "Scan for ideas": "扫描灵感",
  "Review candidate posts and turn strong sources into scripts.":
    "审阅候选帖子，把强素材转成脚本。",
  "Open production": "打开生产",
  "Control the separate Daily100 production runner.": "控制独立的 Daily100 生产运行器。",
  "Review library": "审阅成片库",
  "Inspect renders, exports, and ready-to-post videos.": "检查渲染、导出和待发布视频。",
  "Projects saved today": "今日保存项目",
  "Remix jobs completed today": "今日完成 Remix 任务",
  "Remix jobs failed today": "今日失败 Remix 任务",
  "Daily100 ready to post": "Daily100 待发布",
  "Operations Monitor": "运行监控",
  "Updated {time} from Remix worker jobs, Daily100 state, and local generated files.":
    "更新于 {time}，来源为 Remix worker 任务、Daily100 状态和本地生成文件。",
  "Remix worker active": "Remix worker 活跃任务",
  "{processing} processing, {queued} queued": "{processing} 个处理中，{queued} 个排队中",
  "Remix worker completed": "Remix worker 已完成",
  "{failed} failed in worker history": "worker 历史中 {failed} 个失败",
  "Scanned storage": "已扫描存储",
  "Bounded scan, partial sizes": "有限扫描，大小可能不完整",
  "Known generated + worker paths": "已知生成目录和 worker 目录",
  "Daily100 workers": "Daily100 workers",
  "Daily100 running": "Daily100 运行中",
  "No active Daily100 run": "没有活跃的 Daily100 运行",
  "Remix worker queue mix": "Remix worker 队列组成",
  Processing: "处理中",
  Completed: "已完成",
  "Remix and Daily100 brand activity": "Remix 和 Daily100 品牌活动",
  "{active} active, {ready} ready": "{active} 个活跃，{ready} 个待发布",
  "No brand activity detected.": "未检测到品牌活动。",
  "Storage by area": "按区域查看存储",
  "{bytes} · {files} files{partial}": "{bytes} · {files} 个文件{partial}",
  " · partial": " · 部分",
  "Video folders by disk": "按磁盘查看视频文件夹",
  "{bytes} · {running} running · {items} items{partial}":
    "{bytes} · {running} 个运行中 · {items} 个条目{partial}",
  "No worker folders detected.": "未检测到 worker 文件夹。",
  "Daily100 status": "Daily100 状态",
  "No Daily100 run is active. Remix worker jobs can still be queued or processing.":
    "当前没有活跃的 Daily100 运行。Remix worker 任务仍可排队或处理。",
  Recommendations: "建议",
  "Command Center monitor could not load.": "指挥台监控无法加载。",
  "Last refresh failed: {error}": "上次刷新失败：{error}",
  "Loading command center monitor...": "正在加载指挥台监控...",
  "Video worker is offline": "视频 worker 离线",
  "Start or restart the worker before retrying paused or failed remixes.":
    "重试暂停或失败的 Remix 前，请先启动或重启 worker。",
  "Remix worker queue is very busy": "Remix worker 队列很忙",
  "Failed Remix jobs need triage": "失败的 Remix 任务需要排查",
  "Download final MP4s you need, then use Clean cache on completed folders.":
    "先下载需要的最终 MP4，然后对已完成文件夹使用清理缓存。",
  "A completed video folder is large": "有已完成视频文件夹占用较大",
  "Some provider keys are missing": "部分服务密钥缺失",
  "Provider coverage is partial. Add keys only for providers you currently use.":
    "服务覆盖不完整。只添加当前会用到的服务密钥。",
  "System looks stable": "系统状态稳定",
  "No immediate cleanup or queue action is required.": "当前不需要立即清理或调整队列。",

  // --- Production page ---
  "Daily100 Production": "Daily100 生产",
  "Controls for the Daily100 runner. Remix worker jobs are tracked separately in Command Center and Create.":
    "控制 Daily100 运行器。Remix worker 任务会在指挥台和创建页面单独跟踪。",

  // --- Ideas / Discovery ---
  "Idea inbox": "灵感收件箱",
  Company: "公司",
  Brand: "品牌",
  "Top score": "最高分",
  "Candidate list": "候选列表",
  "Review source material, then send the best angle into Create.":
    "审阅源素材，然后把最好的角度发送到创建页。",
  "Ideas failed: HTTP {status}": "灵感加载失败：HTTP {status}",
  "Scan failed: HTTP {status}": "扫描失败：HTTP {status}",
  "No ideas found. {errors}": "没有找到新灵感。{errors}",
  "{brand} ideas refreshed: {newCount} new, {queued} queued.":
    "{brand} 灵感已刷新：新增 {newCount} 个，队列共 {queued} 个。",
  "Ideas loaded.": "灵感已加载。",
  "Scanning...": "扫描中...",
  "Ideas could not load: {error}": "灵感无法加载：{error}",
  "No ideas in the local queue for {brand}. Run a scan after provider keys are configured, or paste an idea in Create.":
    "{brand} 的本地队列暂无灵感。配置 provider key 后运行扫描，或在创建页手动粘贴一个灵感。",

  // --- Create tabs / Exclusive client batch ---
  "Remix Existing Videos": "Remix 现有视频",
  "Create from Script": "从脚本创建",
  "Client Batch": "客户批量生产",
  Setup: "设置中",
  "Production batch flow driven by the {name} playbook.":
    "由 {name} playbook 驱动的批量生产流程。",
  "Script workbook in order": "按顺序读取脚本 workbook",
  "{name} playbook slots + gallery": "{name} playbook 槽位 + 素材库",
  "AI B-roll fallback + keyword captions": "AI B-roll 兜底 + 关键词字幕",
  "Official reveal and CTA brand close": "官方 reveal 与 CTA 品牌收尾",
  "Production-ready batch flow for the 60-script Dapital workbook.":
    "面向 Dapital 60 条脚本 workbook 的正式批量生产流程。",
  "60-script workbook in order": "60 条脚本 workbook 顺序生产",
  "Peter-left Dapital character layout": "Peter 左侧 Dapital 角色布局",
  "Dapital gallery + fresh AI B-roll": "Dapital 素材库 + 新鲜 AI B-roll",
  "Production-ready batch flow for the 60-script Cluely workbook.":
    "面向 Cluely 60 条脚本 workbook 的正式批量生产流程。",
  "Cluely Peter asset": "Cluely Peter 素材",
  "Meeting/interview B-roll context": "会议/面试语境 B-roll",
  "Cluely brand playbook and CTA": "Cluely 品牌 playbook 与 CTA",
  "Cluely exclusive profile": "Cluely 专属客户档案",
  "Cluely is registered as an exclusive client, but it should not silently reuse the Dapital batch assumptions. The next step is to attach a Cluely script workbook and lock its own B-roll/CTA rules.":
    "Cluely 已注册为专属客户，但不应静默复用 Dapital 的批量生产假设。下一步需要接入 Cluely 脚本 workbook，并锁定它自己的 B-roll/CTA 规则。",
  "Available now": "当前可用",
  "Brand playbook, Cluely Peter asset, homepage reference, and existing Cluely script guidance.":
    "品牌 playbook、Cluely Peter 素材、官网参考和现有 Cluely 脚本指导已可用。",
  "Missing input": "缺少输入",
  "A Cluely script workbook or approved ordered script library, equivalent to Dapital's 60-script file.":
    "需要 Cluely 脚本 workbook 或已批准的有序脚本库，等同于 Dapital 的 60 条脚本文件。",
  "How it will run": "运行方式",
  "Same exclusive batch shell, but with Cluely-specific hooks, meeting/interview B-roll, CTA, cover, and QA.":
    "使用同一个专属批量生产外壳，但换成 Cluely 专属 hook、会议/面试 B-roll、CTA、封面和 QA。",
  "{name} client videos": "{name} 客户视频",
  "{name} client batch": "{name} 客户批量生产",
  "Runs the fixed Dapital flow: workbook script order, Peter left, Dapital gallery plus fresh AI B-roll, keyword captions, music/SFX mix, official Dapital reveal, and CTA brand close.":
    "运行固定 Dapital 流程：按 workbook 脚本顺序、Peter 左侧、Dapital 素材库加新鲜 AI B-roll、关键词字幕、音乐/音效混音、官方 Dapital reveal 和 CTA 品牌收尾。",
  "Runs the Cluely exclusive flow from the 60-script workbook using the Cluely brand playbook, Cluely Peter asset, meeting/interview context B-roll, keyword captions, music/SFX mix, and client-specific output naming.":
    "从 60 条脚本 workbook 运行 Cluely 专属流程，使用 Cluely 品牌 playbook、Cluely Peter 素材、会议/面试语境 B-roll、关键词字幕、音乐/音效混音和客户专属命名。",
  "Start Dapital batch": "启动 Dapital 批量生产",
  "Start Cluely batch": "启动 Cluely 批量生产",
  "No Dapital batches yet.": "还没有 Dapital 批次。",
  "No Cluely batches yet.": "还没有 Cluely 批次。",
  "Failed to load renders.": "成片加载失败。",
  "No run selected": "未选择运行",
  "Batch started.": "批次已启动。",
  "Loading {name} client controls": "正在加载 {name} 客户控制面板",
  "Refreshing...": "刷新中...",
  "Active progress": "当前进度",
  "Active gate": "当前 Gate",
  pass: "通过",
  repair: "需修复",
  fail: "失败",
  PASS: "通过",
  REPAIR: "需修复",
  FAIL: "失败",
  UNSCORED: "未评分",
  "{n} still unscored or no report.": "{n} 个仍未评分或无报告。",
  "Current stage": "当前阶段",
  "All finished": "全部完成",
  "{pass} pass · {repair} repair · {fail} fail":
    "{pass} 通过 · {repair} 需修复 · {fail} 失败",
  "Batch setup": "批次设置",
  "Batch range": "批次范围",
  "Start 1-60": "起始 1-60",
  "Start script": "起始脚本",
  Count: "数量",
  "Render workers": "渲染 worker",
  "Count is how many scripts to render this batch; render workers is how many videos render in parallel (1-4).":
    "数量表示本批次要渲染多少条脚本；渲染 worker 表示并行渲染的视频数（1-4）。",
  "Advanced: file paths": "高级：文件路径",
  "Script workbook": "脚本 workbook",
  "Cover image": "封面图",
  "Output folder": "输出文件夹",
  "Scripts {start}-{end} from the 60-script workbook.":
    "来自 60 条脚本 workbook 的第 {start}-{end} 条。",
  Runs: "运行记录",
  "{n} recent": "最近 {n} 个",
  "No active run": "没有当前运行",
  "{ready}/{total} videos ready": "{ready}/{total} 个视频就绪",
  "Finished videos": "已完成视频",
  "loading...": "加载中...",
  "{n} on the render server": "渲染服务器上 {n} 个",
  "Show active run": "只看当前运行",
  "Showing active run": "正在显示当前运行",
  "Download active .tar": "下载当前 .tar",
  "Download all .tar": "下载全部 .tar",
  "Recent batches:": "最近批次：",
  "{time} · {done} ok{failed}": "{time} · {done} 个成功{failed}",
  " / {n} failed": " / {n} 个失败",
  "Scanning the render server...": "正在扫描渲染服务器...",
  "No finished videos for the selected active run yet.":
    "所选当前运行还没有完成视频。",
  "No finished videos yet — start a batch above and they will appear here for preview and download.":
    "还没有完成视频。先在上方启动一个批次，完成后会在这里预览和下载。",
  Save: "保存",
  "Show more ({n} hidden)": "显示更多（隐藏 {n} 个）",
  "Active run": "当前运行",
  "Download run": "下载本次运行",
  Ready: "就绪",
  Status: "状态",
  Started: "开始时间",
  Gate: "Gate",
  pending: "等待中",
  "Waiting for batch log": "等待批次日志",
  "Waiting for batch log...": "等待批次日志...",
  "Refresh failed.": "刷新失败。",
  "Select or start a run to view progress.": "选择或启动一个运行以查看进度。",

  // --- Settings ---
  "Diagnostics, provider readiness, local paths, and engine setup.":
    "诊断、provider 就绪状态、本地路径和引擎设置。",
  "Local paths": "本地路径",
  "Generated renders": "生成的成片",
  "Ideas queue": "灵感队列",
  "Production state": "生产状态",
  "Worker runtime": "Worker 运行目录",
  Backgrounds: "背景",
  Manifest: "Manifest",
  "Probe command": "探测命令",
  "Run probe after adding or rotating background assets.":
    "添加或轮换背景素材后运行探测。",
  Providers: "Providers",
  present: "已配置",
  missing: "缺失",
  "Only presence is shown. Secret values are never rendered.":
    "这里只显示是否存在。密钥值永远不会渲染出来。",
  Services: "服务",
  Web: "Web",
  "Render host (VPS)": "渲染主机（VPS）",
  "Remix worker": "Remix worker",
  "Video worker": "视频 worker",
  "Studio worker": "Studio worker",
  "Windows worker": "Windows worker",
  optional: "可选",
  "Hard Ad Library": "Hard Ad 库",
  "Upload finished ad clips for Remix variant tail appends.":
    "上传已完成的广告片段，用于追加到 Remix 变体片尾。",
  "Ad Video": "广告视频",
  Name: "名称",
  Version: "版本",
  "Upload Hard Ad": "上传 Hard Ad",
  "MP4, MOV, M4V, or WEBM": "MP4、MOV、M4V 或 WEBM",
  "No hard ads uploaded yet.": "还没有上传 Hard Ad。",
  Enabled: "已启用",
  Disabled: "已禁用",
  "Choose a video and enter an ad name.": "请选择视频并填写广告名称。",
  "Hard ad uploaded.": "Hard Ad 已上传。",
  "Hard ad deleted.": "Hard Ad 已删除。",
  "this hard ad": "这个 Hard Ad",
  'Delete "{label}"?\n\nExisting jobs will not be changed, but this clip will no longer be available for new remix variants.':
    "删除“{label}”？\n\n现有任务不会改变，但这个片段将不再用于新的 Remix 变体。",
  "Delete {label}": "删除 {label}",

  // --- Production console ---
  Daily10: "每日10",
  Daily25: "每日25",
  Daily50: "每日50",
  Daily210: "每日210",
  "Start Daily{n}": "启动每日{n}",
  "Target videos": "目标视频数",
  "Fast preview": "快速预览",
  "Final quality": "最终质量",
  "Non-ad growth": "非广告涨粉",
  "Test renders": "测试成片",
  "Post-ready renders": "可发布成片",
  "Render mode": "渲染模式",
  Output: "输出",
  Options: "选项",
  Actions: "操作",
  "Find new ideas first": "先找新灵感",
  "Pause render": "暂停渲染",
  "Resume render": "继续渲染",
  "Starting worker...": "正在启动 worker...",
  "Waiting for heartbeat": "等待心跳",
  "Start production worker": "启动生产 worker",
  "Stop the current Daily100 run before changing settings.":
    "请先停止当前 Daily100 运行，再修改设置。",
  "A Production request is already running.": "已有生产请求正在执行。",
  "Pause and resume render require the sqlite production worker runtime.":
    "暂停/继续渲染需要 sqlite 生产 worker 运行时。",
  "Fix the production worker status check before starting Daily100.":
    "请先修复生产 worker 状态检查，再启动 Daily100。",
  "Waiting for the production worker heartbeat.": "正在等待生产 worker 心跳。",
  "Stop the current Daily100 run?\n\nQueued Remix worker jobs are separate and will not be stopped by this action.":
    "停止当前 Daily100 运行？\n\n排队中的 Remix worker 任务是独立的，不会被这个操作停止。",
  "Production worker status check failed": "生产 worker 状态检查失败",
  "Daily100 cannot tell whether production workers are available: {error}":
    "Daily100 无法判断生产 worker 是否可用：{error}",
  "Use Refresh after fixing the worker status endpoint or server logs.":
    "修复 worker 状态接口或服务器日志中的问题后，请点击刷新。",
  "Production worker starting": "生产 worker 正在启动",
  "Waiting for a production worker": "等待生产 worker",
  "Production worker required": "需要生产 worker",
  "A local production worker process was started. The console will unlock after its first heartbeat.":
    "本地生产 worker 进程已启动。收到第一次心跳后控制台会解锁。",
  "The Daily100 queue is running, but no worker has heartbeated.":
    "Daily100 队列正在运行，但还没有 worker 发出心跳。",
  "Daily100 needs the separate production runner before starting a batch.":
    "Daily100 启动批次前需要单独的生产 runner。",
  Run: "运行",
  "from the project root, or use": "（在项目根目录），或者使用",
  "to start web, video worker, and production workers together. Refresh after the worker heartbeats.":
    "一次性启动 web、视频 worker 和生产 worker。worker 心跳后请刷新。",
  "Legacy Daily100 runner active": "旧版 Daily100 runner 正在运行",
  "This server cannot launch the separate sqlite production worker, so Start Daily uses the web-process fallback runner. A production worker heartbeat will not appear in this mode.":
    "这台服务器无法启动独立 sqlite 生产 worker，所以 Start Daily 会使用 web 进程兜底 runner。此模式下不会出现生产 worker 心跳。",
  "Queue source discovery, script generation, render prep, upload, and posting review for the Daily100 runner only.":
    "只为 Daily100 runner 排队执行源素材发现、脚本生成、渲染准备、上传和发布审核。",
  "Target set to {label}": "目标已设为 {label}",
  "Render mode: {label}": "渲染模式：{label}",
  "Output: {label}": "输出：{label}",
  "Idea scan disabled": "已关闭灵感扫描",
  "Idea scan enabled": "已开启灵感扫描",
  "Daily100 run failed": "Daily100 运行失败",
  "Review the latest Daily100 activity, fix the blocking issue, then start a fresh run.":
    "请查看最新 Daily100 活动，修复阻塞问题后重新启动。",
  "Prepare worker failed: {detail}": "准备 worker 失败：{detail}",
  "{task} timed out after {seconds}s.": "{task} 在 {seconds} 秒后超时。",
  "Daily100 produced": "Daily100 已产出",
  "Ready to post": "待发布",
  Batch: "批次",
  "No job": "无任务",
  running: "运行中",
  completed: "已完成",
  failed: "失败",
  stopped: "已停止",
  "Daily100 and service workers": "Daily100 与服务 worker",
  "Daily100 queue": "Daily100 队列",
  "Production workers": "生产 worker",
  checking: "检查中",
  idle: "空闲",
  "status error": "状态错误",
  "legacy runner": "旧版 runner",
  "worker unavailable": "worker 不可用",
  "{n} active": "{n} 个活跃",
  "0 active": "0 个活跃",
  "Next.js console is running.": "Next.js 控制台正在运行。",
  "Daily100 has queued work.": "Daily100 有已排队任务。",
  "Use Start Daily100 to create source, script, prepare, render, and upload tasks.":
    "使用启动 Daily100 来创建源素材、脚本、准备、渲染和上传任务。",
  "Production worker status check failed: {error}":
    "生产 worker 状态检查失败：{error}",
  "Daily100 is using the legacy web-process runner because this server is below the sqlite worker runtime requirement.":
    "Daily100 正在使用旧版 web 进程 runner，因为这台服务器低于 sqlite worker 运行时要求。",
  "Production workers require Node 22.5+ with node:sqlite. Set PARKOURFORGE_NODE or use a compatible Node runtime before starting the worker pipeline.":
    "生产 worker 需要带 node:sqlite 的 Node 22.5+。启动 worker pipeline 前，请设置 PARKOURFORGE_NODE 或使用兼容的 Node 运行时。",
  "{n} worker process processing Daily100 queue stages.":
    "{n} 个 worker 进程正在处理 Daily100 队列阶段。",
  "Production worker start was requested. Waiting for the first heartbeat.":
    "已请求启动生产 worker，正在等待第一次心跳。",
  "Queue is running but no production workers have heartbeated yet.":
    "队列正在运行，但还没有生产 worker 发出心跳。",
  "Production workers start with the local production runner.":
    "生产 worker 会随本地生产 runner 启动。",
  "Python Remix video worker is reachable at http://127.0.0.1:8789. Its job queue is separate from Daily100.":
    "Python Remix 视频 worker 可通过 http://127.0.0.1:8789 访问。它的任务队列与 Daily100 分开。",
  "Start the Python video worker when source-video remix jobs are needed.":
    "需要源视频 Remix 任务时，请启动 Python 视频 worker。",
  "Checking Python Remix video worker at http://127.0.0.1:8789.":
    "正在检查 http://127.0.0.1:8789 上的 Python Remix 视频 worker。",
  Source: "源素材",
  Script: "脚本",
  Prepare: "准备",
  Render: "渲染",
  Upload: "上传",
  "Daily100 activity": "Daily100 活动",
  "Live source, script, render, upload, and skip events from the current Daily100 run.":
    "显示当前 Daily100 运行中的源素材、脚本、渲染、上传和跳过事件。",
  "No Daily100 events yet. Remix worker activity is shown in Command Center and Create.":
    "还没有 Daily100 事件。Remix worker 活动会显示在指挥台和创建页。",
  "SOP pass": "SOP 通过",
  "SOP review": "SOP 待审",
  "SOP fail": "SOP 失败",

  // --- Library page ---
  "Local MP4 renders, exports, and review status from completed workflows.":
    "来自已完成工作流的本地 MP4 成片、导出和审核状态。",
  Projects: "项目",
  "Saved project records and generated variants appear here.":
    "保存的项目记录和生成的变体会显示在这里。",
  "No saved project records yet.": "还没有保存的项目记录。",
  "Render filters": "成片筛选",
  "Search filename, engine, or parent job": "搜索文件名、引擎或父任务",
  "Render engine": "渲染引擎",
  "All engines": "全部引擎",
  Remotion: "Remotion 渲染",
  "worker-ffmpeg": "Worker 渲染",
  "Best only ({n})": "只看最佳（{n}）",
  "Showing {rendered}/{total} disk renders": "显示 {rendered}/{total} 个磁盘成片",
  Renders: "成片",
  "Finished MP4 files found on disk from Remotion and the Remix video worker.":
    "磁盘中由 Remotion 和 Remix 视频 worker 生成的已完成 MP4 文件。",
  "No renders yet. Create a Studio MP4 or finish a Remix worker job.":
    "还没有成片。请先创建一个 Studio MP4，或完成一个 Remix worker 任务。",
  "No disk renders match the current filters.": "没有磁盘成片匹配当前筛选条件。",
  "ready to review": "待审核",
  "best variant": "最佳变体",
  "parent {id}": "父任务 {id}",
  Best: "最佳",
  "Mark best": "标记最佳",
  "Open Remix": "打开 Remix",
  "Open Studio": "打开 Studio",
  "Preview render": "预览成片",
  "No source details yet.": "还没有源素材详情。",
  "No actions yet": "暂无操作",
  Idea: "灵感",
  "Manual script": "手动脚本",
  "Social URL": "社交链接",
  "Instagram/upload source": "Instagram/上传源素材",
  saved: "已保存",
  scripted: "已生成脚本",
  "variants ready": "变体已就绪",
  rendering: "渲染中",
  "ready to post": "可发布",
  posted: "已发布",

  // --- Remix error cards ---
  "Render failed": "渲染失败",
  "Provider request too large": "Provider 请求过大",
  "Instagram login required": "需要 Instagram 登录",
  "Instagram rate limited": "Instagram 限流",
  "Provider quota or billing issue": "Provider 额度或账单问题",
  "Missing worker artifact": "缺少 worker 中间产物",
  "Source video failed": "源视频处理失败",
  "Video frame extraction failed": "视频抽帧失败",
  "Worker connection failed": "Worker 连接失败",
  "The worker stopped before it returned a specific reason. Retry the job or delete it and queue a fresh variant.":
    "worker 在返回具体原因前停止了。请重试该任务，或删除后重新排队一个新变体。",
  "The model request included too much video data. The worker should use a compressed review clip before retrying this job.":
    "模型请求包含的视频数据过多。重试前 worker 应使用压缩后的审核片段。",
  "Instagram put this source behind a login wall. Configure the worker's Instagram session cookie (IG_SESSIONID), then retry this job.":
    "Instagram 要求登录才能访问该源素材。请配置 worker 的 Instagram session cookie（IG_SESSIONID），然后重试。",
  "Instagram is rate-limiting the worker. Wait a few minutes, then retry this job.":
    "Instagram 正在限制 worker 请求。请等待几分钟后重试。",
  "A model provider rejected the request. Check the configured key, billing, and quota, then retry this job.":
    "模型 provider 拒绝了请求。请检查配置的 key、账单和额度，然后重试。",
  "The worker expected an intermediate video or report that was not created. Retry this job; if it repeats, open artifacts or delete it and queue a fresh variant.":
    "worker 需要的中间视频或报告没有生成。请重试；如果反复出现，请打开产物检查，或删除后重新排队新变体。",
  "The worker could not fetch or read the source video. Upload the MP4 directly or retry with a fresh source URL.":
    "worker 无法获取或读取源视频。请直接上传 MP4，或换一个新的源 URL 重试。",
  "The worker could not read one of the sampled source frames. This usually means the source video duration metadata does not match its decodable frames.":
    "worker 无法读取某个抽样源帧。通常是源视频时长元数据和可解码帧不一致。",
  "The render was interrupted by a timeout or local worker connection issue. Make sure the worker is still online, then retry.":
    "渲染被超时或本地 worker 连接问题中断。请确认 worker 仍在线，然后重试。",
  "The worker failed. Retry the job or inspect artifacts for details.":
    "worker 执行失败。请重试该任务，或检查产物获取详情。",
  "Parent work directory is missing.": "父级工作目录缺失。",
  "Worker process failed: {detail}": "worker 进程执行失败：{detail}",
};
