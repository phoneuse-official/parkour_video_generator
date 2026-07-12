#!/usr/bin/env ruby
# frozen_string_literal: true

require "yaml"
require "date"

ROOT = File.expand_path("..", __dir__)
DEFAULT_LIBRARY_ROOT = "/Volumes/Mac SSD/ParkourForge/broll"
SCHEMA_PATH = File.join(ROOT, "broll_library", "schema.yaml")

class BrollLibraryValidator
  attr_reader :errors, :warnings

  def initialize(root)
    @root = File.expand_path(root)
    @errors = []
    @warnings = []
    @schema = read_yaml(SCHEMA_PATH)
  end

  def run
    validate_root
    validate_library_manifest
    validate_sources_manifest
    validate_clips_manifest
    validate_timeline_analyses_manifest
    print_report
    exit(errors.empty? ? 0 : 1)
  end

  private

  attr_reader :root, :schema

  def validate_root
    fail_unless(File.directory?(root), "Missing B-roll library root: #{root}")
    fail_unless(File.exist?(SCHEMA_PATH), "Missing schema: #{relative(SCHEMA_PATH)}")
  end

  def validate_library_manifest
    path = File.join(root, "manifests", "library.yaml")
    fail_unless(File.exist?(path), "Missing library manifest: #{path}")
    return unless File.exist?(path)

    data = load_yaml(path)
    context = path
    validate_required_fields(data, schema.dig("library", "required_top_level_fields"), context)
    validate_equal(data["root_path"], root, "#{context}: root_path must equal #{root.inspect}.")

    directories = data["directories"] || {}
    schema.dig("library", "required_directories").each do |key|
      rel = directories[key]
      fail_unless(rel.is_a?(String) && !rel.empty?, "#{context}: directories.#{key} is required.")
      next unless rel.is_a?(String)

      fail_unless(File.directory?(File.join(root, rel)), "#{context}: directory does not exist: #{rel}")
    end

    manifests = data["manifests"] || {}
    schema.dig("library", "required_manifests").each do |key|
      rel = manifests[key]
      fail_unless(rel.is_a?(String) && !rel.empty?, "#{context}: manifests.#{key} is required.")
      next unless rel.is_a?(String)

      fail_unless(File.exist?(File.join(root, rel)), "#{context}: manifest does not exist: #{rel}")
    end

    validate_array_subset(data["platforms"], schema.fetch("platforms"), "#{context}: platforms")
    validate_array_subset(data["slot_types"], schema.fetch("slot_types"), "#{context}: slot_types")
    validate_array_subset(data["asset_intents"], schema.fetch("asset_intents"), "#{context}: asset_intents")
  end

  def validate_sources_manifest
    path = File.join(root, "manifests", "sources.yaml")
    fail_unless(File.exist?(path), "Missing sources manifest: #{path}")
    return unless File.exist?(path)

    data = load_yaml(path)
    sources = data["source_videos"]
    fail_unless(sources.is_a?(Array), "#{path}: source_videos must be an array.")
    return unless sources.is_a?(Array)

    sources.each_with_index do |source, index|
      context = "#{path}: source_videos[#{index}]"
      validate_required_fields(source, schema.dig("source_video", "required_fields"), context)
      validate_array_subset([source["platform"]], schema.fetch("platforms"), "#{context}: platform")
      validate_required_fields(source["metadata"] || {}, schema.dig("source_video", "required_metadata_fields"), "#{context}.metadata")
      validate_required_fields(source["rights"] || {}, schema.dig("source_video", "required_rights_fields"), "#{context}.rights")
      validate_required_fields(source["qa"] || {}, schema.dig("source_video", "required_qa_fields"), "#{context}.qa")
      validate_local_file(source["local_path"], context)
    end
  end

  def validate_clips_manifest
    path = File.join(root, "manifests", "clips.yaml")
    fail_unless(File.exist?(path), "Missing clips manifest: #{path}")
    return unless File.exist?(path)

    data = load_yaml(path)
    clips = data["clips"]
    fail_unless(clips.is_a?(Array), "#{path}: clips must be an array.")
    return unless clips.is_a?(Array)

    clips.each_with_index do |clip, index|
      context = "#{path}: clips[#{index}]"
      validate_required_fields(clip, schema.dig("clip", "required_fields"), context)
      validate_array_subset([clip["source_platform"]], schema.fetch("platforms"), "#{context}: source_platform")
      validate_array_subset(clip["slot_types"] || [], schema.fetch("slot_types"), "#{context}: slot_types")
      validate_array_subset(clip["asset_intents"] || [], schema.fetch("asset_intents"), "#{context}: asset_intents")
      validate_required_fields(clip["quality"] || {}, schema.dig("clip", "required_quality_fields"), "#{context}.quality")
      validate_required_fields(clip["rights"] || {}, schema.dig("clip", "required_rights_fields"), "#{context}.rights")
      validate_required_fields(clip["qa"] || {}, schema.dig("clip", "required_qa_fields"), "#{context}.qa")
      validate_numeric_range(clip["start_sec"], clip["end_sec"], "#{context}: start_sec/end_sec")
      validate_local_file(clip["local_path"], context)
    end
  end

  def validate_timeline_analyses_manifest
    path = File.join(root, "manifests", "timeline-analyses.yaml")
    fail_unless(File.exist?(path), "Missing timeline analyses manifest: #{path}")
    return unless File.exist?(path)

    data = load_yaml(path)
    analyses = data["analyses"]
    fail_unless(analyses.is_a?(Array), "#{path}: analyses must be an array.")
    return unless analyses.is_a?(Array)

    analyses.each_with_index do |analysis, index|
      context = "#{path}: analyses[#{index}]"
      validate_required_fields(analysis, schema.dig("timeline_analysis", "required_fields"), context)
      validate_array_subset([analysis["input_mode"]], schema.dig("timeline_analysis", "input_modes"), "#{context}: input_mode")
      validate_required_fields(analysis["qa"] || {}, schema.dig("timeline_analysis", "required_qa_fields"), "#{context}.qa")
      validate_local_file(analysis["source_video_path"], context)
      validate_local_file(analysis["output_path"], context)
      validate_timing_v03(analysis["timing"], "#{context}.timing") if analysis.key?("timing")
      validate_retry_events_v03(analysis["retry_events"], "#{context}.retry_events") if analysis.key?("retry_events")
      validate_promotion_v03(analysis["promotion"], "#{context}.promotion") if analysis.key?("promotion")

      segments = analysis["segments"]
      fail_unless(segments.is_a?(Array), "#{context}: segments must be an array.")
      next unless segments.is_a?(Array)

      segments.each_with_index do |segment, segment_index|
        segment_context = "#{context}.segments[#{segment_index}]"
        validate_required_fields(segment, schema.dig("timeline_analysis", "required_segment_fields"), segment_context)
        validate_numeric_range(segment["start_sec"], segment["end_sec"], "#{segment_context}: start_sec/end_sec")
        validate_array_subset(segment["slot_candidates"] || [], schema.fetch("slot_types"), "#{segment_context}: slot_candidates")
        validate_array_subset(segment["asset_intents"] || [], schema.fetch("asset_intents"), "#{segment_context}: asset_intents")
        validate_segment_promotion_v03(segment, segment_context) if segment.key?("promotion_status")
      end
    end
  end

  def validate_timing_v03(timing, context)
    fail_unless(timing.is_a?(Hash), "#{context}: must be an object.")
    return unless timing.is_a?(Hash)

    schema.dig("timeline_analysis", "timing_stage_fields_v03").each do |field|
      next unless timing.key?(field)

      fail_unless(timing[field].is_a?(Numeric) && timing[field] >= 0, "#{context}.#{field}: must be a non-negative number.")
    end
  end

  def validate_retry_events_v03(retry_events, context)
    fail_unless(retry_events.is_a?(Array), "#{context}: must be an array.")
    return unless retry_events.is_a?(Array)

    retry_events.each_with_index do |event, index|
      event_context = "#{context}[#{index}]"
      validate_required_fields(event, schema.dig("timeline_analysis", "retry_event_fields_v03"), event_context)
      fail_unless(event["attempt"].is_a?(Integer) && event["attempt"].positive?, "#{event_context}.attempt: must be a positive integer.")
    end
  end

  def validate_promotion_v03(promotion, context)
    validate_required_fields(promotion, schema.dig("timeline_analysis", "required_promotion_fields_v03"), context)
    return unless promotion.is_a?(Hash)

    %w[production_candidate_segments approved_production_segments research_reference_segments].each do |field|
      fail_unless(promotion[field].is_a?(Integer) && promotion[field] >= 0, "#{context}.#{field}: must be a non-negative integer.")
    end
  end

  def validate_segment_promotion_v03(segment, context)
    validate_array_subset([segment["promotion_status"]], schema.dig("timeline_analysis", "promotion_statuses"), "#{context}: promotion_status")
    fail_unless(segment["promotion_reasons"].is_a?(Array), "#{context}: promotion_reasons must be an array.") if segment.key?("promotion_reasons")
  end

  def validate_local_file(local_path, context)
    return warn_unless(false, "#{context}: local_path is missing.") unless local_path.is_a?(String) && !local_path.empty?

    path = local_path.start_with?("/") ? local_path : File.join(root, local_path)
    warn_unless(File.exist?(path), "#{context}: local file missing: #{local_path}")
  end

  def validate_numeric_range(start_sec, end_sec, context)
    fail_unless(start_sec.is_a?(Numeric), "#{context}: start_sec must be numeric.")
    fail_unless(end_sec.is_a?(Numeric), "#{context}: end_sec must be numeric.")
    return unless start_sec.is_a?(Numeric) && end_sec.is_a?(Numeric)

    fail_unless(end_sec > start_sec, "#{context}: end_sec must be greater than start_sec.")
  end

  def validate_required_fields(data, fields, context)
    fail_unless(data.is_a?(Hash), "#{context}: must be an object.")
    return unless data.is_a?(Hash)

    fields.each do |field|
      fail_unless(data.key?(field), "#{context}: missing required field #{field}.")
    end
  end

  def validate_array_subset(actual, allowed, context)
    fail_unless(actual.is_a?(Array), "#{context}: must be an array.")
    return unless actual.is_a?(Array)

    actual.each do |value|
      fail_unless(allowed.include?(value), "#{context}: unsupported value #{value.inspect}.")
    end
  end

  def validate_equal(actual, expected, message)
    fail_unless(actual == expected, message)
  end

  def load_yaml(path)
    read_yaml(path)
  rescue Psych::Exception => e
    fail_unless(false, "#{path}: invalid YAML: #{e.message}")
    {}
  end

  # Psych 4+ disables aliases unless explicitly opted in. The production
  # manifests intentionally use YAML anchors for repeated allowed_use arrays,
  # so keep safe loading while allowing aliases and ordinary timestamp types.
  def read_yaml(path)
    YAML.safe_load(
      File.read(path),
      permitted_classes: [Date, Time],
      aliases: true,
      filename: path
    ) || {}
  end

  def fail_unless(condition, message)
    errors << message unless condition
  end

  def warn_unless(condition, message)
    warnings << message unless condition
  end

  def relative(path)
    path.sub("#{ROOT}/", "")
  end

  def print_report
    if errors.empty?
      puts "B-roll library validation passed."
    else
      puts "B-roll library validation failed."
      errors.each { |error| puts "- ERROR: #{error}" }
    end
    warnings.each { |warning| puts "- WARNING: #{warning}" }
    puts "- root: #{root}"
  end
end

root = ENV.fetch("BROLL_LIBRARY_ROOT", DEFAULT_LIBRARY_ROOT)
if ARGV[0] == "--root" && ARGV[1]
  root = ARGV[1]
end

BrollLibraryValidator.new(root).run
