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
};
