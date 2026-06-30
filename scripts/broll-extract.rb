#!/usr/bin/env ruby
# frozen_string_literal: true

require "digest"
require "fileutils"
require "json"
require "open3"
require "optparse"
require "pathname"
require "set"
require "time"
require "yaml"

DEFAULT_LIBRARY_ROOT = "/Volumes/Mac SSD/ParkourForge/broll"
MEDIA_EXTENSIONS = %w[.mp4 .mov .mkv .webm].freeze

options = {
  root: ENV.fetch("BROLL_LIBRARY_ROOT", DEFAULT_LIBRARY_ROOT),
  platform: "auto",
  handle: nil,
  dry_run: false,
  download_only: false,
  extract_fixed_candidates: false,
  contact_sheet: true,
  cookies_from_browser: nil
}

ARGV.shift if ARGV.first == "--"

OptionParser.new do |opts|
  opts.banner = "Usage: ruby scripts/broll-extract.rb --url URL [options]"
  opts.on("--url URL", "Source URL from YouTube, Instagram, TikTok, or X.") { |value| options[:url] = value }
  opts.on("--platform NAME", "youtube, instagram, tiktok, x, web, local, or auto.") { |value| options[:platform] = value }
  opts.on("--handle HANDLE", "Creator/account handle used for storage path.") { |value| options[:handle] = value }
  opts.on("--root PATH", "B-roll library root. Defaults to SSD root.") { |value| options[:root] = value }
  opts.on("--cookies-from-browser NAME", "Pass browser cookies to yt-dlp, for example chrome.") { |value| options[:cookies_from_browser] = value }
  opts.on("--extract-fixed-candidates", "Cut a small fixed set of needs_review candidate clips.") { options[:extract_fixed_candidates] = true }
  opts.on("--download-only", "Download and index the source video only.") { options[:download_only] = true }
  opts.on("--no-contact-sheet", "Skip contact sheet generation.") { options[:contact_sheet] = false }
  opts.on("--dry-run", "Print planned commands without downloading or writing manifests.") { options[:dry_run] = true }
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

def run_command(args, dry_run: false)
  puts args.join(" ")
  return ["", "", true] if dry_run

  stdout, stderr, status = Open3.capture3(*args)
  [stdout, stderr, status.success?]
end

def infer_platform(url)
  case url
  when /youtu\.be|youtube\.com/i then "youtube"
  when /instagram\.com/i then "instagram"
  when /tiktok\.com/i then "tiktok"
  when /(?:^|\/\/)(?:www\.)?(?:x|twitter)\.com/i then "x"
  else "web"
  end
end

def sanitize_path_part(value)
  value.to_s.downcase.gsub(/^@/, "").gsub(/[^a-z0-9._-]+/, "-").gsub(/^-|-$/, "")
end

def newest_media_file(dir)
  Dir.glob(File.join(dir, "**", "*"))
    .select { |path| File.file?(path) && MEDIA_EXTENSIONS.include?(File.extname(path).downcase) }
    .max_by { |path| File.mtime(path) }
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
  abort_with("ffprobe failed: #{stderr}") unless ok

  data = JSON.parse(stdout)
  stream = (data["streams"] || [{}]).first || {}
  duration = data.dig("format", "duration").to_f
  fps = parse_fps(stream["r_frame_rate"])
  {
    "duration_sec" => duration.round(3),
    "width" => stream["width"],
    "height" => stream["height"],
    "fps" => fps
  }
end

def parse_fps(value)
  return nil unless value

  parts = value.split("/")
  return value.to_f if parts.length == 1
  return nil if parts[1].to_f.zero?

  (parts[0].to_f / parts[1].to_f).round(3)
end

def load_yaml(path, fallback)
  return fallback unless File.exist?(path)

  YAML.load_file(path) || fallback
end

def write_yaml(path, data)
  File.write(path, data.to_yaml)
end

def relative_to_root(root, path)
  Pathname.new(path).relative_path_from(Pathname.new(root)).to_s
rescue StandardError
  path
end

def append_unique_source(manifest_path, entry)
  data = load_yaml(manifest_path, { "version" => "0.1", "library_id" => "parkourforge-ssd-broll-library", "source_videos" => [] })
  data["source_videos"] ||= []
  existing = data["source_videos"].find { |source| source["source_id"] == entry["source_id"] || source["source_url"] == entry["source_url"] }
  if existing
    existing.merge!(entry)
  else
    data["source_videos"] << entry
  end
  write_yaml(manifest_path, data)
end

def append_clips(manifest_path, entries)
  data = load_yaml(manifest_path, { "version" => "0.1", "library_id" => "parkourforge-ssd-broll-library", "clips" => [] })
  data["clips"] ||= []
  existing_ids = data["clips"].map { |clip| clip["clip_id"] }.to_set
  entries.each do |entry|
    next if existing_ids.include?(entry["clip_id"])

    data["clips"] << entry
  end
  write_yaml(manifest_path, data)
end

def candidate_windows(duration)
  return [] unless duration.positive?

  starts = [0.0, duration * 0.25, duration * 0.5, [duration - 4.0, 0].max].uniq
  starts.map.with_index do |start, index|
    clip_duration = [3.0, duration - start].min
    next if clip_duration < 1.5

    {
      index: index + 1,
      start_sec: start.round(3),
      end_sec: (start + clip_duration).round(3),
      duration_sec: clip_duration.round(3)
    }
  end.compact
end

abort_with("--url is required. Use --help for options.") unless options[:url]
abort_with("yt-dlp is not installed.") unless command_available?("yt-dlp")
abort_with("ffmpeg is not installed.") unless command_available?("ffmpeg")
abort_with("ffprobe is not installed.") unless command_available?("ffprobe")

root = File.expand_path(options[:root])
platform = options[:platform] == "auto" ? infer_platform(options[:url]) : options[:platform]
handle = sanitize_path_part(options[:handle] || "unknown")
download_dir = File.join(root, "source-videos", platform, handle)
FileUtils.mkdir_p(download_dir) unless options[:dry_run]

output_template = File.join(download_dir, "%(upload_date>%Y%m%d)s-%(uploader_id|unknown)s-%(id)s.%(ext)s")
download_cmd = ["yt-dlp", "--write-info-json", "--no-overwrites", "-o", output_template]
download_cmd += ["--cookies-from-browser", options[:cookies_from_browser]] if options[:cookies_from_browser]
download_cmd << options[:url]

stdout, stderr, ok = run_command(download_cmd, dry_run: options[:dry_run])
abort_with("yt-dlp failed: #{stderr}") unless ok

if options[:dry_run]
  puts "Dry run complete. Library root: #{root}"
  exit 0
end

media_path = newest_media_file(download_dir)
abort_with("No downloaded media file found in #{download_dir}") unless media_path

metadata = ffprobe_metadata(media_path)
info_json = "#{media_path.sub(/\.[^.]+\z/, "")}.info.json"
info = File.exist?(info_json) ? JSON.parse(File.read(info_json)) : {}
source_id = "src_#{Digest::SHA256.hexdigest("#{options[:url]}|#{media_path}")[0, 16]}"
now = Time.now.utc.iso8601

source_entry = {
  "source_id" => source_id,
  "platform" => platform,
  "source_url" => options[:url],
  "creator_handle" => options[:handle] || info["uploader_id"] || info["channel"] || "unknown",
  "local_path" => relative_to_root(root, media_path),
  "downloaded_at" => now,
  "metadata" => {
    "title" => info["title"],
    "duration_sec" => metadata["duration_sec"],
    "width" => metadata["width"],
    "height" => metadata["height"],
    "fps" => metadata["fps"],
    "view_count" => info["view_count"]
  },
  "rights" => {
    "rights_status" => "public_candidate",
    "publish_risk" => "medium",
    "allowed_use" => ["research_reference"]
  },
  "qa" => {
    "decode_ok" => true,
    "vertical_safe" => metadata["height"].to_i >= metadata["width"].to_i,
    "has_platform_watermark" => platform == "tiktok",
    "brand_safety" => "needs_review"
  }
}

append_unique_source(File.join(root, "manifests", "sources.yaml"), source_entry)

if options[:contact_sheet]
  sheet_dir = File.join(root, "contact-sheets", platform, handle)
  FileUtils.mkdir_p(sheet_dir)
  sheet_path = File.join(sheet_dir, "#{source_id}.jpg")
  run_command([
    "ffmpeg",
    "-y",
    "-i",
    media_path,
    "-vf",
    "fps=1/5,scale=320:-1,tile=3x3",
    "-frames:v",
    "1",
    sheet_path
  ])
end

clip_entries = []
if options[:extract_fixed_candidates] && !options[:download_only]
  clip_dir = File.join(root, "clips", "concept_visual", source_id)
  FileUtils.mkdir_p(clip_dir)
  candidate_windows(metadata["duration_sec"].to_f).each do |window|
    clip_id = "#{source_id}_c#{window[:index].to_s.rjust(2, "0")}"
    clip_path = File.join(clip_dir, "#{clip_id}.mp4")
    run_command([
      "ffmpeg",
      "-y",
      "-ss",
      window[:start_sec].to_s,
      "-to",
      window[:end_sec].to_s,
      "-i",
      media_path,
      "-c",
      "copy",
      clip_path
    ])
    clip_entries << {
      "clip_id" => clip_id,
      "source_id" => source_id,
      "source_platform" => platform,
      "source_url" => options[:url],
      "creator_handle" => source_entry["creator_handle"],
      "local_path" => relative_to_root(root, clip_path),
      "start_sec" => window[:start_sec],
      "end_sec" => window[:end_sec],
      "duration_sec" => window[:duration_sec],
      "slot_types" => ["concept_visual"],
      "asset_intents" => ["social_video"],
      "semantic_tags" => [],
      "quality" => {
        "decode_ok" => true,
        "width" => metadata["width"],
        "height" => metadata["height"],
        "fps" => metadata["fps"],
        "motion_score" => nil,
        "text_readability" => "unknown",
        "crop_safe_vertical" => metadata["height"].to_i >= metadata["width"].to_i,
        "watermark_detected" => platform == "tiktok"
      },
      "rights" => {
        "rights_status" => "public_candidate",
        "publish_risk" => "medium",
        "allowed_use" => ["research_reference"],
        "provenance" => "downloaded_by_yt_dlp"
      },
      "qa" => {
        "status" => "needs_review",
        "issues" => ["Fixed-window candidate requires semantic tagging and publish review before production use."]
      }
    }
  end
  append_clips(File.join(root, "manifests", "clips.yaml"), clip_entries)
end

run_entry = {
  "run_id" => "run_#{Digest::SHA256.hexdigest("#{options[:url]}|#{now}")[0, 12]}",
  "created_at" => now,
  "source_url" => options[:url],
  "platform" => platform,
  "source_id" => source_id,
  "downloaded_path" => relative_to_root(root, media_path),
  "contact_sheet" => options[:contact_sheet],
  "fixed_candidate_count" => clip_entries.length
}
run_manifest_path = File.join(root, "manifests", "extraction-runs.yaml")
run_data = load_yaml(run_manifest_path, { "version" => "0.1", "library_id" => "parkourforge-ssd-broll-library", "runs" => [] })
run_data["runs"] ||= []
run_data["runs"] << run_entry
write_yaml(run_manifest_path, run_data)

puts "B-roll source indexed: #{source_id}"
puts "Downloaded: #{media_path}"
puts "Candidate clips: #{clip_entries.length}"
