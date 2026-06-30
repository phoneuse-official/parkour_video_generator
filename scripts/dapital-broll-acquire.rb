#!/usr/bin/env ruby
# frozen_string_literal: true

require "digest"
require "fileutils"
require "json"
require "open3"
require "optparse"
require "pathname"
require "time"
require "yaml"

ROOT = File.expand_path("..", __dir__)
DEFAULT_CONFIG = File.join(ROOT, "broll_library", "dapital_acquisition.yaml")
DEFAULT_LIBRARY_ROOT = "/Volumes/Mac SSD/ParkourForge/broll"
MEDIA_EXTENSIONS = %w[.mp4 .mov .mkv .webm].freeze

options = {
  config: DEFAULT_CONFIG,
  root: ENV.fetch("BROLL_LIBRARY_ROOT", DEFAULT_LIBRARY_ROOT),
  cookies_from_browser: "chrome",
  max_seed_urls: nil,
  max_search_queries: nil,
  urls_file: nil,
  dry_run: false,
  skip_seed_urls: false,
  skip_search: false,
  match_filter: "duration <= 180",
  download_archive: nil
}

ARGV.shift if ARGV.first == "--"

OptionParser.new do |opts|
  opts.banner = "Usage: ruby scripts/dapital-broll-acquire.rb [options]"
  opts.on("--config PATH", "Acquisition YAML config.") { |value| options[:config] = value }
  opts.on("--root PATH", "B-roll library root.") { |value| options[:root] = value }
  opts.on("--cookies-from-browser NAME", "yt-dlp browser cookies, default chrome.") { |value| options[:cookies_from_browser] = value }
  opts.on("--max-seed-urls N", Integer, "Limit seed URLs.") { |value| options[:max_seed_urls] = value }
  opts.on("--max-search-queries N", Integer, "Limit search query groups.") { |value| options[:max_search_queries] = value }
  opts.on("--urls-file PATH", "Plain-text URL file to append as discovered seed URLs.") { |value| options[:urls_file] = value }
  opts.on("--match-filter FILTER", "yt-dlp match filter.") { |value| options[:match_filter] = value }
  opts.on("--skip-seed-urls", "Skip direct URL seeds.") { options[:skip_seed_urls] = true }
  opts.on("--skip-search", "Skip search queries.") { options[:skip_search] = true }
  opts.on("--dry-run", "Print commands without downloading.") { options[:dry_run] = true }
  opts.on("-h", "--help", "Show help.") do
    puts opts
    exit 0
  end
end.parse!

def abort_with(message)
  warn message
  exit 1
end

def command_available?(name)
  system("command", "-v", name, out: File::NULL, err: File::NULL)
end

def run_command(args, dry_run: false, timeout: nil)
  puts args.join(" ")
  return ["", "", true] if dry_run

  stdout = +""
  stderr = +""
  status = nil
  Open3.popen3(*args) do |stdin, out, err, wait_thr|
    stdin.close
    out_thread = Thread.new { stdout << out.read.to_s }
    err_thread = Thread.new { stderr << err.read.to_s }
    if timeout
      started = Time.now
      loop do
        break if wait_thr.join(0.2)
        if Time.now - started > timeout
          Process.kill("TERM", wait_thr.pid)
          sleep 1
          Process.kill("KILL", wait_thr.pid) rescue nil
          break
        end
      end
    end
    status = wait_thr.value
    out_thread.join
    err_thread.join
  end
  [stdout, stderr, status&.success?]
end

def sanitize(value)
  value.to_s.downcase.gsub(/^@/, "").gsub(/[^a-z0-9._-]+/, "-").gsub(/^-|-$/, "")
end

def infer_platform(url)
  case url
  when /youtu\.be|youtube\.com|^ytsearch/i then "youtube"
  when /instagram\.com/i then "instagram"
  when /tiktok\.com/i then "tiktok"
  when /(?:^|\/\/)(?:www\.)?(?:x|twitter)\.com/i then "x"
  else "web"
  end
end

def handle_from_url(url)
  match = url.to_s.match(%r{(?:x|twitter)\.com/([^/]+)/status/}i)
  match ? match[1] : nil
end

def newest_media_files(dir, since)
  Dir.glob(File.join(dir, "**", "*"))
    .select { |path| File.file?(path) && !File.basename(path).start_with?("._") && MEDIA_EXTENSIONS.include?(File.extname(path).downcase) && File.mtime(path) >= since }
    .sort_by { |path| File.mtime(path) }
end

def ffprobe_metadata(path)
  stdout, stderr, ok = run_command([
    "ffprobe",
    "-v",
    "error",
    "-show_entries",
    "format=duration:stream=width,height,r_frame_rate",
    "-select_streams",
    "v:0",
    "-of",
    "json",
    path
  ])
  return nil unless ok

  data = JSON.parse(stdout)
  stream = (data["streams"] || [{}]).first || {}
  {
    "duration_sec" => data.dig("format", "duration").to_f.round(3),
    "width" => stream["width"],
    "height" => stream["height"],
    "fps" => parse_fps(stream["r_frame_rate"])
  }
rescue StandardError
  nil
end

def parse_fps(value)
  return nil unless value

  parts = value.split("/")
  return value.to_f if parts.length == 1
  return nil if parts[1].to_f.zero?

  (parts[0].to_f / parts[1].to_f).round(3)
end

def relative_to_root(root, path)
  Pathname.new(path).relative_path_from(Pathname.new(root)).to_s
rescue StandardError
  path
end

def load_yaml(path, fallback)
  File.exist?(path) ? YAML.load_file(path) || fallback : fallback
end

def write_yaml(path, data)
  FileUtils.mkdir_p(File.dirname(path))
  File.write(path, data.to_yaml)
end

def append_unique_source(manifest_path, entry)
  data = load_yaml(manifest_path, { "version" => "0.1", "library_id" => "parkourforge-ssd-broll-library", "source_videos" => [] })
  data["source_videos"] ||= []
  existing = data["source_videos"].find { |source| source["source_id"] == entry["source_id"] || source["source_url"] == entry["source_url"] || source["local_path"] == entry["local_path"] }
  existing ? existing.merge!(entry) : data["source_videos"] << entry
  write_yaml(manifest_path, data)
end

def info_json_for(media_path)
  candidate = media_path.sub(/\.[^.]+\z/, ".info.json")
  return candidate if File.exist?(candidate)

  nil
end

def source_entry_for(root, media_path, source_url, platform, handle, item)
  metadata = ffprobe_metadata(media_path)
  return nil unless metadata

  info_path = info_json_for(media_path)
  info = info_path ? JSON.parse(File.read(info_path)) : {}
  now = Time.now.utc.iso8601
  id_input = [source_url, media_path, info["id"]].compact.join("|")
  {
    "source_id" => "dapital_src_#{Digest::SHA256.hexdigest(id_input)[0, 16]}",
    "brand_id" => "dapital",
    "collection_id" => "dapital-video-broll-v0.1",
    "platform" => platform,
    "source_url" => source_url,
    "creator_handle" => handle || info["uploader_id"] || info["channel"] || "unknown",
    "local_path" => relative_to_root(root, media_path),
    "downloaded_at" => now,
    "acquisition" => {
      "group" => item["group"],
      "tags" => item["tags"] || [],
      "query" => item["query"],
      "seed_url" => item["url"]
    },
    "metadata" => {
      "title" => info["title"],
      "duration_sec" => metadata["duration_sec"],
      "width" => metadata["width"],
      "height" => metadata["height"],
      "fps" => metadata["fps"],
      "view_count" => info["view_count"]
    },
    "rights" => {
      "rights_status" => item["rights_status"] || "unknown_high_risk",
      "publish_risk" => item["publish_risk"] || "high",
      "allowed_use" => [item["allowed_use"] || "research_reference"]
    },
    "qa" => {
      "decode_ok" => true,
      "vertical_safe" => metadata["height"].to_i >= metadata["width"].to_i,
      "has_platform_watermark" => platform == "tiktok",
      "brand_safety" => "needs_review"
    }
  }
rescue StandardError => e
  warn "source entry failed for #{media_path}: #{e.message}"
  nil
end

def yt_dlp_download(root, item, options)
  platform = item["platform"] || infer_platform(item["url"] || item["query"])
  handle = sanitize(item["handle"] || item["group"] || "dapital")
  dir = File.join(root, "source-videos", platform, handle)
  FileUtils.mkdir_p(dir) unless options[:dry_run]
  archive = options[:download_archive] || File.join(root, "manifests", "dapital-yt-dlp-archive.txt")
  output_template = File.join(dir, "%(upload_date>%Y%m%d)s-%(uploader_id|unknown)s-%(id)s.%(ext)s")
  target = item["yt_target"] || item["url"]
  cmd = [
    "yt-dlp",
    "--write-info-json",
    "--print",
    "after_move:filepath",
    "--no-overwrites",
    "--ignore-errors",
    "--download-archive",
    archive,
    "--match-filter",
    options[:match_filter],
    "-S",
    "res:720,ext:mp4:m4a",
    "--recode-video",
    "mp4",
    "-o",
    output_template
  ]
  cmd += ["--cookies-from-browser", options[:cookies_from_browser]] if options[:cookies_from_browser].to_s != ""
  cmd << target
  since = Time.now - 2
  stdout, stderr, ok = run_command(cmd, dry_run: options[:dry_run], timeout: 900)
  printed_files = stdout.lines
    .map(&:strip)
    .select { |line| MEDIA_EXTENSIONS.include?(File.extname(line).downcase) }
    .select { |line| File.exist?(line) }
  files = options[:dry_run] ? [] : printed_files
  files = newest_media_files(dir, since) if files.empty? && !options[:dry_run]
  {
    "ok" => ok,
    "platform" => platform,
    "handle" => handle,
    "target" => target,
    "group" => item["group"],
    "tags" => item["tags"] || [],
    "stdout_tail" => stdout[-1500..] || stdout,
    "stderr_tail" => stderr[-2500..] || stderr,
    "files" => files
  }
end

abort_with("yt-dlp is not installed.") unless command_available?("yt-dlp")
abort_with("ffprobe is not installed.") unless command_available?("ffprobe")
config = YAML.load_file(options[:config])
root = File.expand_path(options[:root])
FileUtils.mkdir_p(File.join(root, "reports", "dapital-acquisition")) unless options[:dry_run]

seed_items = options[:skip_seed_urls] ? [] : (config["seed_urls"] || [])
seed_items = seed_items.first(options[:max_seed_urls]) if options[:max_seed_urls]

if options[:urls_file]
  urls = File.readlines(options[:urls_file]).map(&:strip).reject { |line| line.empty? || line.start_with?("#") }.uniq
  seed_items += urls.map do |url|
    {
      "url" => url,
      "platform" => infer_platform(url),
      "handle" => handle_from_url(url) || "x-discovered",
      "group" => "x_discovered_bulk",
      "tags" => ["x_discovered", "trading_context", "research_reference"],
      "rights_status" => "unknown_high_risk",
      "allowed_use" => "research_reference",
      "publish_risk" => "high"
    }
  end
end

query_items = []
unless options[:skip_search]
  (config.dig("search_queries", "youtube") || []).each do |query|
    max_results = query["max_results"] || 5
    query_items << query.merge(
      "platform" => "youtube",
      "handle" => "dapital-#{query["group"]}",
      "yt_target" => "ytsearch#{max_results}:#{query["query"]}",
      "allowed_use" => "research_reference",
      "rights_status" => "unknown_high_risk",
      "publish_risk" => "high"
    )
  end
end
query_items = query_items.first(options[:max_search_queries]) if options[:max_search_queries]

items = seed_items + query_items
run_id = "dapital_acq_#{Time.now.utc.strftime("%Y%m%dT%H%M%SZ")}"
rows = []
source_entries = []
items.each_with_index do |item, index|
  puts "[#{index + 1}/#{items.length}] #{item["group"]}: #{item["url"] || item["yt_target"]}"
  result = yt_dlp_download(root, item, options)
  entries = result["files"].map do |file|
    source_entry_for(root, file, item["url"] || result["target"], result["platform"], result["handle"], item)
  end.compact
  entries.each { |entry| append_unique_source(File.join(root, "manifests", "sources.yaml"), entry) } unless options[:dry_run]
  source_entries.concat(entries)
  rows << result.merge(
    "source_ids" => entries.map { |entry| entry["source_id"] },
    "file_count" => result["files"].length
  )
end

summary = {
  "run_id" => run_id,
  "created_at" => Time.now.utc.iso8601,
  "brand_id" => "dapital",
  "collection_id" => "dapital-video-broll-v0.1",
  "config_path" => options[:config],
  "library_root" => root,
  "dry_run" => options[:dry_run],
  "items_requested" => items.length,
  "download_success_count" => rows.count { |row| row["ok"] },
  "download_failure_count" => rows.count { |row| !row["ok"] },
  "downloaded_file_count" => rows.sum { |row| row["file_count"].to_i },
  "source_entry_count" => source_entries.length,
  "source_ids" => source_entries.map { |entry| entry["source_id"] },
  "rows" => rows
}

unless options[:dry_run]
  report_dir = File.join(root, "reports", "dapital-acquisition", run_id)
  FileUtils.mkdir_p(report_dir)
  File.write(File.join(report_dir, "summary.json"), JSON.pretty_generate(summary))
  md = []
  md << "# Dapital B-roll Acquisition #{run_id}"
  md << ""
  md << "- items_requested: #{summary["items_requested"]}"
  md << "- download_success_count: #{summary["download_success_count"]}"
  md << "- download_failure_count: #{summary["download_failure_count"]}"
  md << "- downloaded_file_count: #{summary["downloaded_file_count"]}"
  md << "- source_entry_count: #{summary["source_entry_count"]}"
  md << ""
  md << "| # | Group | OK | Files | Target |"
  md << "|---:|---|---|---:|---|"
  rows.each_with_index do |row, index|
    md << "| #{index + 1} | #{row["group"]} | #{row["ok"] ? "yes" : "no"} | #{row["file_count"]} | `#{row["target"].to_s.gsub("|", "\\|")}` |"
  end
  File.write(File.join(report_dir, "summary.md"), "#{md.join("\n")}\n")
  puts File.join(report_dir, "summary.md")
end

puts JSON.pretty_generate(summary.slice(
  "run_id",
  "items_requested",
  "download_success_count",
  "download_failure_count",
  "downloaded_file_count",
  "source_entry_count"
))
