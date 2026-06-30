#!/usr/bin/env ruby
# frozen_string_literal: true

require "base64"
require "digest"
require "fileutils"
require "json"
require "net/http"
require "open3"
require "optparse"
require "pathname"
require "time"
require "uri"
require "yaml"

DEFAULT_LIBRARY_ROOT = "/Volumes/Mac SSD/ParkourForge/broll"
DEFAULT_MODEL = "gemini-3.5-flash"
DEFAULT_FALLBACK_MODELS = "gemini-3.1-pro-preview,gemini-3-flash-preview"
SLOT_TYPES = %w[hook_graphic proof_source concept_visual reaction_meme product_bridge cta_card].freeze
ASSET_INTENTS = %w[
  gameplay source_screenshot source_video screen_recording social_video reaction_clip meme_clip app_ui
  product_ui product_homepage social_feed comment_section creator_reaction money_pnl trading_dashboard chart generated_image
].freeze

options = {
  root: ENV.fetch("BROLL_LIBRARY_ROOT", DEFAULT_LIBRARY_ROOT),
  source_id: nil,
  video: nil,
  source_url: nil,
  platform: "local",
  creator_handle: "unknown",
  model: ENV.fetch("BROLL_ANALYZER_MODEL", DEFAULT_MODEL),
  fallback_models: ENV.fetch("BROLL_ANALYZER_FALLBACK_MODELS", DEFAULT_FALLBACK_MODELS),
  provider: "gemini",
  input_mode: "frame_grid",
  rights_status: "unknown_high_risk",
  allowed_use: "research_reference",
  source_kind: "social_reference",
  sample_every_sec: 2.0,
  max_frames: 12,
  dry_run: false,
  no_model: false,
  timeout_sec: 180
}

ARGV.shift if ARGV.first == "--"

OptionParser.new do |opts|
  opts.banner = "Usage: ruby scripts/broll-analyze.rb --source-id ID | --video PATH [options]"
  opts.on("--source-id ID", "Source id from SSD manifests/sources.yaml.") { |value| options[:source_id] = value }
  opts.on("--video PATH", "Local video path to analyze.") { |value| options[:video] = value }
  opts.on("--source-url URL", "Source URL when analyzing a local file.") { |value| options[:source_url] = value }
  opts.on("--platform NAME", "youtube, instagram, tiktok, x, web, or local.") { |value| options[:platform] = value }
  opts.on("--creator-handle HANDLE", "Creator handle for local video analysis.") { |value| options[:creator_handle] = value }
  opts.on("--root PATH", "B-roll library root. Defaults to SSD root.") { |value| options[:root] = value }
  opts.on("--model NAME", "Primary Gemini model. Default: #{DEFAULT_MODEL}") { |value| options[:model] = value }
  opts.on("--fallback-models LIST", "Comma-separated fallback models.") { |value| options[:fallback_models] = value }
  opts.on("--rights-status VALUE", "owned, licensed, approved, unknown_high_risk, forbidden.") { |value| options[:rights_status] = value }
  opts.on("--allowed-use VALUE", "research_reference, production_candidate, approved_production.") { |value| options[:allowed_use] = value }
  opts.on("--source-kind VALUE", "social_reference, owned_capture, generated_asset, approved_brand_asset.") { |value| options[:source_kind] = value }
  opts.on("--sample-every-sec N", Float, "Frame sampling interval.") { |value| options[:sample_every_sec] = value }
  opts.on("--max-frames N", Integer, "Maximum frames sent to the model.") { |value| options[:max_frames] = value }
  opts.on("--timeout-sec N", Integer, "HTTP timeout.") { |value| options[:timeout_sec] = value }
  opts.on("--dry-run", "Write prompt/input artifacts but do not call Gemini.") { options[:dry_run] = true }
  opts.on("--no-model", "Use deterministic placeholder analysis instead of Gemini.") { options[:no_model] = true }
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

def run_command(args)
  stdout = capture_command(args)
  stdout
end

def capture_command(args)
  stdout, stderr, status = Open3.capture3(*args)
  raise "#{args.first} failed: #{stderr}" unless status.success?

  stdout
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
  path.to_s
end

def read_env_file(path)
  return {} unless File.exist?(path)

  File.readlines(path).each_with_object({}) do |line, env|
    stripped = line.strip
    next if stripped.empty? || stripped.start_with?("#") || !stripped.include?("=")

    key, value = stripped.split("=", 2)
    env[key] = value.to_s.strip.gsub(/\A['"]|['"]\z/, "")
  end
end

def source_from_manifest(root, source_id)
  data = load_yaml(File.join(root, "manifests", "sources.yaml"), { "source_videos" => [] })
  (data["source_videos"] || []).find { |source| source["source_id"] == source_id }
end

def ffprobe_metadata(path)
  stdout = run_command([
    "ffprobe",
    "-v",
    "error",
    "-show_entries",
    "format=duration:stream=width,height,r_frame_rate",
    "-select_streams",
    "v:0",
    "-of",
    "json",
    path.to_s
  ])
  data = JSON.parse(stdout)
  stream = (data["streams"] || [{}]).first || {}
  {
    duration_sec: data.dig("format", "duration").to_f,
    width: stream["width"].to_i,
    height: stream["height"].to_i,
    fps: parse_fps(stream["r_frame_rate"])
  }
end

def parse_fps(value)
  return nil unless value

  parts = value.split("/")
  return value.to_f if parts.length == 1
  return nil if parts[1].to_f.zero?

  (parts[0].to_f / parts[1].to_f).round(3)
end

def extract_sample_frames(video_path, frames_dir, sample_every_sec, max_frames)
  FileUtils.mkdir_p(frames_dir)
  Dir.glob(File.join(frames_dir, "*.jpg")).each { |path| File.delete(path) }
  capture_command([
    "ffmpeg",
    "-y",
    "-i",
    video_path.to_s,
    "-vf",
    "fps=1/#{sample_every_sec},scale=360:-1",
    "-frames:v",
    max_frames.to_s,
    File.join(frames_dir, "frame_%03d.jpg")
  ])
  Dir.glob(File.join(frames_dir, "frame_*.jpg")).sort
end

def extract_sample_frames_with_retry(video_path, frames_dir, sample_every_sec, max_frames, retry_events)
  attempts = [
    { sample_every_sec: sample_every_sec, max_frames: max_frames, reason: "primary" },
    { sample_every_sec: [sample_every_sec * 1.5, sample_every_sec + 1.0].max, max_frames: [max_frames, 10].min, reason: "sparser_sampling" },
    { sample_every_sec: [sample_every_sec * 2.0, sample_every_sec + 2.0].max, max_frames: [max_frames, 8].min, reason: "low_frame_count_retry" }
  ]
  last_error = nil
  attempts.each_with_index do |attempt, index|
    begin
      frames = extract_sample_frames(video_path, frames_dir, attempt[:sample_every_sec], attempt[:max_frames])
      raise "ffmpeg returned no sampled frames" if frames.empty?

      retry_events << {
        "stage" => "frame_extraction",
        "attempt" => index + 1,
        "action" => "success",
        "sample_every_sec" => attempt[:sample_every_sec],
        "max_frames" => attempt[:max_frames]
      } if index.positive?
      return frames
    rescue StandardError => e
      last_error = e
      retry_events << {
        "stage" => "frame_extraction",
        "attempt" => index + 1,
        "action" => "retry",
        "reason" => e.message.to_s[0, 240],
        "next_strategy" => attempts[index + 1]&.fetch(:reason, "none")
      }
    end
  end
  raise last_error
end

def build_contact_sheet(frames, output_path)
  return nil if frames.empty?

  list_path = "#{output_path}.txt"
  File.write(list_path, frames.map { |frame| "file '#{frame.gsub("'", "'\\\\''")}'" }.join("\n"))
  run_command([
    "ffmpeg",
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    list_path,
    "-vf",
    "scale=320:-1,tile=3x4",
    "-frames:v",
    "1",
    output_path
  ])
  output_path
end

def image_content(path)
  encoded = Base64.strict_encode64(File.binread(path))
  {
    "type" => "image_url",
    "image_url" => {
      "url" => "data:image/jpeg;base64,#{encoded}"
    }
  }
end

def build_prompt(metadata, source)
  duration = metadata[:duration_sec].round(2)
  <<~PROMPT
    You are the B-roll timeline analyzer for a short-form product video production system.
    Analyze the sampled frames/contact sheet from one source video.

    Goal: identify reusable B-roll clip candidates for Create/Studio.
    Do not decide final legal approval. Return research/production candidate metadata only.

    Source:
    - source_id: #{source[:source_id]}
    - platform: #{source[:platform]}
    - source_url: #{source[:source_url]}
    - creator_handle: #{source[:creator_handle]}
    - source_kind: #{source[:source_kind]}
    - rights_status: #{source[:rights_status]}
    - allowed_use: #{source[:allowed_use]}
    - duration_sec: #{duration}
    - frame sampling: evenly sampled across the video

    Return STRICT JSON only with this schema:
    {
      "summary": "short summary of the source video and reusable visual grammar",
      "segments": [
        {
          "start_sec": 0.0,
          "end_sec": 3.0,
          "visual_summary": "what is visible",
          "slot_candidates": ["hook_graphic", "proof_source", "concept_visual", "reaction_meme", "product_bridge", "cta_card"],
          "asset_intents": ["source_video", "screen_recording", "social_video", "reaction_clip", "product_ui", "social_feed", "comment_section", "chart"],
          "semantic_tags": ["short lowercase tags"],
          "text_readability": "readable|partial|unreadable|none|unknown",
          "publish_risk": "low|medium|high",
          "slot_confidence": 0.0,
          "timestamp_confidence": 0.0,
          "candidate_quality": "excellent|good|usable|weak|reject",
          "usable_for_research": true,
          "usable_for_production_candidate": false,
          "production_blockers": ["copyright_ip|wrong_brand|unapproved_logo|platform_watermark|face_or_creator|unreadable_text|fake_ui|low_quality|none"],
          "qa_flags": ["short issues"],
          "reason": "why this clip could be useful as B-roll"
        }
      ],
      "clip_recommendations": [
        {
          "start_sec": 0.0,
          "end_sec": 3.0,
          "priority": 1,
          "best_for": "hook_graphic|proof_source|concept_visual|reaction_meme|product_bridge|cta_card",
          "reason": "short"
        }
      ],
      "global_qa": {
        "watermark_risk": "none|low|medium|high|unknown",
        "brand_safety": "pass|needs_review|fail",
        "production_readiness": "research_reference|production_candidate|approved_production",
        "notes": ["short"]
      }
    }

    Rules:
    - Prefer meaningful 2-5 second segments, not noisy micro segments.
    - Use proof_source only for real readable source, UI, article, repo, chart, data, social post, or screen recording.
    - Use reaction_meme only for a reaction/punchline/tension visual.
    - Use product_bridge only for real product UI/homepage/brand surface; never infer approval.
    - Mark public social clips as medium publish risk unless clearly owned/approved.
    - If rights_status is owned, licensed, or approved and the clip has no visible third-party IP, creator face, platform watermark, or unapproved logo, it may be low publish risk.
    - Set usable_for_research=true for useful format-learning examples even if they are not publish-safe.
    - Set usable_for_production_candidate=true only when the clip is generic/owned/safe enough to consider for auto attach.
    - If a clip contains recognizable third-party IP, Family Guy characters, Minecraft gameplay, platform watermarks, creator faces, or unapproved logos, usable_for_production_candidate must be false and production_blockers must explain why.
    - slot_confidence should reflect how confident you are that the slot label is correct.
    - timestamp_confidence should be lower when boundaries are approximate because they come from sampled frames.
    - candidate_quality should rate visual usefulness for B-roll, not legal approval.
    - If timestamps are approximate from sampled frames, still return useful approximate ranges.
  PROMPT
end

def build_repair_prompt(raw_text)
  <<~PROMPT
    Convert the following model output into STRICT valid JSON matching the original requested schema.
    Return JSON only. Do not add markdown.

    MODEL_OUTPUT:
    #{raw_text.to_s[0, 60_000]}
  PROMPT
end

def model_sequence(primary, fallbacks)
  [primary, *fallbacks.split(",").map(&:strip)].reject(&:empty?).uniq
end

def chat_completion(api_base, api_key, model, messages, timeout_sec)
  uri = URI("#{api_base.rstrip}/chat/completions")
  request = Net::HTTP::Post.new(uri)
  request["Authorization"] = "Bearer #{api_key}"
  request["Content-Type"] = "application/json"
  request.body = JSON.dump({
    model: model,
    messages: messages,
    temperature: 0.0
  })
  http = Net::HTTP.new(uri.host, uri.port)
  http.use_ssl = uri.scheme == "https"
  http.open_timeout = 15
  http.read_timeout = timeout_sec
  response = http.request(request)
  unless response.is_a?(Net::HTTPSuccess)
    raise "HTTP #{response.code}: #{response.body.to_s[0, 500]}"
  end
  payload = JSON.parse(response.body)
  payload.dig("choices", 0, "message", "content").to_s
end

def extract_json_object(text)
  JSON.parse(text)
rescue JSON::ParserError
  match = text.match(/\{.*\}/m)
  raise unless match

  JSON.parse(match[0].gsub(/,\s*([}\]])/, "\\1"))
end

def timed_stage(timings, name)
  started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
  result = yield
  timings[name] ||= 0.0
  timings[name] += Process.clock_gettime(Process::CLOCK_MONOTONIC) - started
  result
end

def rounded_timings(timings)
  timings.transform_values { |value| value.round(3) }
end

def clean_segment(segment, duration)
  start_sec = segment["start_sec"].to_f
  end_sec = segment["end_sec"].to_f
  end_sec = [end_sec, start_sec + 0.5].max
  end_sec = [end_sec, duration].min if duration.positive?
  {
    "start_sec" => start_sec.round(3),
    "end_sec" => end_sec.round(3),
    "visual_summary" => segment["visual_summary"].to_s,
    "slot_candidates" => Array(segment["slot_candidates"]).map(&:to_s) & SLOT_TYPES,
    "asset_intents" => Array(segment["asset_intents"]).map(&:to_s) & ASSET_INTENTS,
    "semantic_tags" => Array(segment["semantic_tags"]).map { |tag| tag.to_s.downcase.gsub(/[^a-z0-9_ -]+/, "").strip }.reject(&:empty?).uniq,
    "text_readability" => segment["text_readability"].to_s.empty? ? "unknown" : segment["text_readability"].to_s,
    "publish_risk" => %w[low medium high].include?(segment["publish_risk"].to_s) ? segment["publish_risk"].to_s : "medium",
    "slot_confidence" => clamp_float(segment["slot_confidence"], 0.0, 1.0, 0.5),
    "timestamp_confidence" => clamp_float(segment["timestamp_confidence"], 0.0, 1.0, 0.45),
    "candidate_quality" => clean_quality(segment["candidate_quality"]),
    "usable_for_research" => boolean_value(segment["usable_for_research"], true),
    "usable_for_production_candidate" => boolean_value(segment["usable_for_production_candidate"], false),
    "production_blockers" => clean_blockers(segment["production_blockers"]),
    "qa_flags" => Array(segment["qa_flags"]).map(&:to_s),
    "reason" => segment["reason"].to_s
  }
end

def clamp_float(value, minimum, maximum, fallback)
  number = Float(value)
  [[number, minimum].max, maximum].min.round(3)
rescue StandardError
  fallback
end

def boolean_value(value, fallback)
  return value if value == true || value == false
  return true if value.to_s.downcase == "true"
  return false if value.to_s.downcase == "false"

  fallback
end

def clean_quality(value)
  quality = value.to_s
  return quality if %w[excellent good usable weak reject].include?(quality)

  "usable"
end

def clean_blockers(value)
  blockers = Array(value).map { |item| item.to_s.downcase.gsub(/[^a-z0-9_ -]+/, "").strip }.reject(&:empty?).uniq
  blockers.empty? ? ["none"] : blockers
end

def material_blockers(segment)
  Array(segment["production_blockers"]).map(&:to_s).reject { |blocker| blocker.empty? || blocker == "none" }
end

def production_allowed_by_source?(source_payload)
  %w[owned licensed approved].include?(source_payload[:rights_status].to_s) &&
    %w[production_candidate approved_production].include?(source_payload[:allowed_use].to_s)
end

def assign_promotion_status(segment, source_payload)
  reasons = []
  reasons << "source_not_production_approved" unless production_allowed_by_source?(source_payload)
  reasons << "model_did_not_mark_production_candidate" unless segment["usable_for_production_candidate"]
  reasons << "publish_risk_not_low" unless segment["publish_risk"] == "low"
  reasons << "candidate_quality_too_low" unless %w[excellent good usable].include?(segment["candidate_quality"])
  blockers = material_blockers(segment)
  reasons << "production_blockers_present:#{blockers.join(',')}" unless blockers.empty?
  if reasons.empty?
    segment["promotion_status"] = source_payload[:allowed_use] == "approved_production" ? "approved_production" : "production_candidate"
    segment["promotion_reasons"] = ["passed_v03_gate"]
  else
    segment["promotion_status"] = "research_reference"
    segment["promotion_reasons"] = reasons
  end
  segment
end

def promotion_summary(segments)
  counts = segments.each_with_object(Hash.new(0)) { |segment, memo| memo[segment["promotion_status"]] += 1 }
  {
    "production_candidate_segments" => counts["production_candidate"],
    "approved_production_segments" => counts["approved_production"],
    "research_reference_segments" => counts["research_reference"],
    "gate_version" => "broll_promotion_v0.3",
    "gate" => {
      "requires_source_rights" => %w[owned licensed approved],
      "requires_allowed_use" => %w[production_candidate approved_production],
      "requires_publish_risk" => "low",
      "requires_candidate_quality" => %w[excellent good usable],
      "blocks_on_production_blockers" => true
    }
  }
end

def placeholder_analysis(metadata)
  duration = metadata[:duration_sec].to_f
  end_sec = [[duration, 3.0].min, 0.5].max
  {
    "summary" => "Placeholder timeline analysis generated without a model.",
    "segments" => [
      {
        "start_sec" => 0.0,
        "end_sec" => end_sec.round(3),
        "visual_summary" => "Unreviewed opening visual candidate from sampled frames.",
        "slot_candidates" => ["concept_visual"],
        "asset_intents" => ["social_video"],
        "semantic_tags" => [],
        "text_readability" => "unknown",
        "publish_risk" => "medium",
        "slot_confidence" => 0.35,
        "timestamp_confidence" => 0.35,
        "candidate_quality" => "weak",
        "usable_for_research" => true,
        "usable_for_production_candidate" => false,
        "production_blockers" => ["model_skipped"],
        "qa_flags" => ["Model analysis was skipped; requires review."],
        "reason" => "Opening window is a default research candidate until Gemini timeline analysis runs."
      }
    ],
    "clip_recommendations" => [
      {
        "start_sec" => 0.0,
        "end_sec" => end_sec.round(3),
        "priority" => 1,
        "best_for" => "concept_visual",
        "reason" => "Default no-model placeholder candidate."
      }
    ],
    "global_qa" => {
      "watermark_risk" => "unknown",
      "brand_safety" => "needs_review",
      "production_readiness" => "research_reference",
      "notes" => ["Gemini model was not called."]
    }
  }
end

def append_analysis(manifest_path, entry)
  data = load_yaml(manifest_path, { "version" => "0.1", "library_id" => "parkourforge-ssd-broll-library", "analyses" => [] })
  data["analyses"] ||= []
  data["analyses"].reject! { |analysis| analysis["analysis_id"] == entry["analysis_id"] }
  data["analyses"] << entry
  write_yaml(manifest_path, data)
end

abort_with("ffmpeg is not installed.") unless command_available?("ffmpeg")
abort_with("ffprobe is not installed.") unless command_available?("ffprobe")

root = File.expand_path(options[:root])
timings = {}
retry_events = []
source = nil
if options[:source_id]
  source = source_from_manifest(root, options[:source_id])
  abort_with("Source id not found in manifests/sources.yaml: #{options[:source_id]}") unless source
  source_video_path = source["local_path"].start_with?("/") ? source["local_path"] : File.join(root, source["local_path"])
else
  abort_with("Provide --source-id or --video.") unless options[:video]
  source_video_path = File.expand_path(options[:video])
  source = {
    source_id: "local_#{Digest::SHA256.hexdigest(source_video_path)[0, 16]}",
    platform: options[:platform],
    source_url: options[:source_url] || source_video_path,
    creator_handle: options[:creator_handle],
    rights_status: options[:rights_status],
    allowed_use: options[:allowed_use],
    source_kind: options[:source_kind]
  }
end
abort_with("Source video not found: #{source_video_path}") unless File.exist?(source_video_path)

metadata = timed_stage(timings, "ffprobe") { ffprobe_metadata(source_video_path) }
analysis_id = "analysis_#{Digest::SHA256.hexdigest("#{source[:source_id] || source["source_id"]}|#{options[:model]}|#{Time.now.to_f}")[0, 16]}"
source_id = source[:source_id] || source["source_id"]
platform = source[:platform] || source["platform"]
source_url = source[:source_url] || source["source_url"]
creator_handle = source[:creator_handle] || source["creator_handle"] || "unknown"
rights_status = source[:rights_status] || source["rights_status"] || source.dig("rights", "rights_status") || options[:rights_status]
allowed_use = source[:allowed_use] || source["allowed_use"] || source.dig("rights", "allowed_use") || options[:allowed_use]
source_kind = source[:source_kind] || source["source_kind"] || options[:source_kind]
analysis_dir = File.join(root, "reports", "timeline-analyses", source_id, analysis_id)
frames_dir = File.join(analysis_dir, "frames")
FileUtils.mkdir_p(analysis_dir)
begin
  frames = timed_stage(timings, "frame_extraction") do
    extract_sample_frames_with_retry(source_video_path, frames_dir, options[:sample_every_sec], options[:max_frames], retry_events)
  end
rescue StandardError => e
  abort_with("Frame extraction failed after retries: #{e.message}")
end
contact_sheet = timed_stage(timings, "contact_sheet_generation") { build_contact_sheet(frames, File.join(analysis_dir, "contact-sheet.jpg")) }

source_payload = {
  source_id: source_id,
  platform: platform,
  source_url: source_url,
  creator_handle: creator_handle,
  rights_status: rights_status,
  allowed_use: allowed_use,
  source_kind: source_kind
}
prompt = build_prompt(metadata, source_payload)
prompt_path = File.join(analysis_dir, "prompt.txt")
File.write(prompt_path, prompt)

input_summary = {
  "source_video_path" => relative_to_root(root, source_video_path),
  "frames" => frames.map { |frame| relative_to_root(root, frame) },
  "contact_sheet" => contact_sheet ? relative_to_root(root, contact_sheet) : nil,
  "model" => options[:model],
  "fallback_models" => options[:fallback_models],
  "input_mode" => options[:input_mode]
}
File.write(File.join(analysis_dir, "input.json"), JSON.pretty_generate(input_summary))

if options[:dry_run]
  puts "Dry run complete."
  puts "Prompt: #{prompt_path}"
  puts "Contact sheet: #{contact_sheet}"
  exit 0
end

raw_text = nil
model_used = nil
model_available = false
model_error = nil
if options[:no_model]
  parsed = placeholder_analysis(metadata)
else
  env = read_env_file(File.join(Dir.pwd, ".env.local"))
  api_base = ENV["HEYTOKEN_API_BASE"] || env["HEYTOKEN_API_BASE"] || ENV["OPENAI_BASE_URL"] || env["OPENAI_BASE_URL"]
  api_key = ENV["HEYTOKEN_API_KEY"] || env["HEYTOKEN_API_KEY"] || ENV["VECTORENGINE_API_KEY"] || env["VECTORENGINE_API_KEY"] || ENV["OPENAI_API_KEY"] || env["OPENAI_API_KEY"]
  abort_with("Gemini-compatible API base/key missing. Use --no-model or configure HEYTOKEN/VECTORENGINE.") unless api_base && api_key
  content = [{ "type" => "text", "text" => prompt }]
  content << image_content(contact_sheet) if contact_sheet
  messages = [{ "role" => "user", "content" => content }]
  errors = []
  parsed = nil
  model_sequence(options[:model], options[:fallback_models]).each do |model|
    begin
      raw_text = timed_stage(timings, "model_call") { chat_completion(api_base, api_key, model, messages, options[:timeout_sec]) }
      model_used = model
      model_available = true
      begin
        parsed = timed_stage(timings, "json_parse") { extract_json_object(raw_text) }
      rescue JSON::ParserError => e
        retry_events << {
          "stage" => "json_parse",
          "attempt" => 1,
          "action" => "repair_prompt",
          "model" => model,
          "reason" => e.message.to_s[0, 240]
        }
        repair_messages = [{ "role" => "user", "content" => build_repair_prompt(raw_text) }]
        raw_text = timed_stage(timings, "model_call") { chat_completion(api_base, api_key, model, repair_messages, options[:timeout_sec]) }
        parsed = timed_stage(timings, "json_parse") { extract_json_object(raw_text) }
        retry_events << {
          "stage" => "json_parse",
          "attempt" => 2,
          "action" => "success",
          "model" => model
        }
      end
      break
    rescue StandardError => e
      errors << "#{model}: #{e.message}"
      retry_events << {
        "stage" => parsed ? "model_sequence" : "model_or_parse",
        "attempt" => errors.length,
        "action" => "fallback_model",
        "model" => model,
        "reason" => e.message.to_s[0, 240]
      }
      model_error = errors.join(" | ")
    end
  end
  abort_with("Gemini analysis failed: #{model_error}") unless parsed
end

raw_path = File.join(analysis_dir, "raw.txt")
File.write(raw_path, raw_text || JSON.pretty_generate(parsed))
segments = Array(parsed["segments"])
  .map { |segment| clean_segment(segment, metadata[:duration_sec]) }
  .select { |segment| segment["end_sec"] > segment["start_sec"] }
  .map { |segment| assign_promotion_status(segment, source_payload) }
output = {
  "analysis_id" => analysis_id,
  "source_id" => source_id,
  "source_video_path" => relative_to_root(root, source_video_path),
  "created_at" => Time.now.utc.iso8601,
  "provider" => options[:provider],
  "model" => model_used || options[:model],
  "input_mode" => options[:input_mode],
  "source" => source_payload.transform_keys(&:to_s),
  "summary" => parsed["summary"].to_s,
  "segments" => segments,
  "clip_recommendations" => Array(parsed["clip_recommendations"]),
  "global_qa" => parsed["global_qa"] || {},
  "promotion" => promotion_summary(segments),
  "timing" => rounded_timings(timings),
  "retry_events" => retry_events,
  "artifacts" => input_summary.merge("prompt" => relative_to_root(root, prompt_path), "raw" => relative_to_root(root, raw_path)),
  "qa" => {
    "status" => segments.empty? ? "needs_review" : "pass",
    "issues" => segments.empty? ? ["Timeline analyzer returned no usable segments."] : [],
    "parse_ok" => true,
    "model_available" => model_available || options[:no_model]
  }
}
output_path = File.join(analysis_dir, "analysis.json")
timed_stage(timings, "output_write") { File.write(output_path, JSON.pretty_generate(output.merge("timing" => rounded_timings(timings)))) }
output["timing"] = rounded_timings(timings)

manifest_entry = output.slice(
  "analysis_id",
  "source_id",
  "source_video_path",
  "created_at",
  "provider",
  "model",
  "input_mode",
  "segments",
  "promotion",
  "timing",
  "retry_events",
  "qa"
).merge("output_path" => relative_to_root(root, output_path))
timed_stage(timings, "manifest_write") { append_analysis(File.join(root, "manifests", "timeline-analyses.yaml"), manifest_entry.merge("timing" => rounded_timings(timings))) }

puts "B-roll timeline analysis written: #{output_path}"
puts "Segments: #{segments.length}"
puts "Timing: #{JSON.dump(rounded_timings(timings))}"
