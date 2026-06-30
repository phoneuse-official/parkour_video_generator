#!/usr/bin/env ruby
# frozen_string_literal: true

require "yaml"

ROOT = File.expand_path("..", __dir__)
PLAYBOOK_DIR = File.join(ROOT, "brand_playbooks")
SCHEMA_PATH = File.join(PLAYBOOK_DIR, "schema.yaml")
FIXTURE_DIR = File.join(PLAYBOOK_DIR, "fixtures")

class Validator
  attr_reader :errors, :warnings

  def initialize
    @errors = []
    @warnings = []
    @schema = YAML.load_file(SCHEMA_PATH)
  end

  def run
    validate_schema_file
    validate_playbooks
    validate_fixtures
    print_report
    exit(errors.empty? ? 0 : 1)
  end

  private

  attr_reader :schema

  def validate_schema_file
    fail_unless(File.exist?(SCHEMA_PATH), "Missing schema: #{relative(SCHEMA_PATH)}")
    fail_unless(schema["brands"].is_a?(Array) && !schema["brands"].empty?, "Schema must define brands.")
  end

  def validate_playbooks
    schema.fetch("brands").each do |brand_id|
      path = File.join(PLAYBOOK_DIR, "#{brand_id}.yaml")
      fail_unless(File.exist?(path), "Missing playbook for #{brand_id}: #{relative(path)}")
      next unless File.exist?(path)

      data = load_yaml(path)
      context = relative(path)
      validate_required_fields(data, schema.fetch("required_top_level_fields"), context)
      validate_equal(data["brand_id"], brand_id, "#{context}: brand_id must be #{brand_id}.")
      validate_min_count(data["hook_territories"], schema.dig("minimums", "hook_territories"), "#{context}: hook_territories")
      validate_min_count(data["target_users"], schema.dig("minimums", "target_users"), "#{context}: target_users")
      validate_min_count(data.dig("cta_library", "comment_keywords"), schema.dig("minimums", "cta_comment_keywords"), "#{context}: cta_library.comment_keywords")
      validate_min_count(data["product_bridge_patterns"], schema.dig("minimums", "product_bridge_patterns"), "#{context}: product_bridge_patterns")
      validate_unique_ids(data["hook_territories"], "#{context}: hook_territories")
      validate_slot_rules(data, context)
      validate_script_rules(data, context)
      validate_broll_defaults(data, context)
      validate_acquisition_rules(data, context)
      validate_source_policy(data, context)
      validate_publish_safety(data, context)
      validate_visual_quality_rules(data, context)
      validate_sop_gate_policy(data, context)
      validate_no_generated_proof(data, context)
    end
  end

  def validate_fixtures
    schema.fetch("brands").each do |brand_id|
      path = File.join(FIXTURE_DIR, "#{brand_id}.sample.yaml")
      fail_unless(File.exist?(path), "Missing fixture for #{brand_id}: #{relative(path)}")
      next unless File.exist?(path)

      data = load_yaml(path)
      context = relative(path)
      validate_required_fields(data, schema.dig("fixture_requirements", "required_top_level_fields"), context)
      plan = data["video_plan"]
      validate_required_fields(plan, schema.dig("fixture_requirements", "required_video_plan_fields"), "#{context}: video_plan")
      validate_equal(plan["brand_id"], brand_id, "#{context}: fixture brand_id must be #{brand_id}.")
      validate_fixture_script_mode(plan, context)
      validate_fixture_lines(plan, context)
      validate_fixture_product_placement(plan, context)
      validate_fixture_broll(plan, context)
      validate_fixture_acquisition(plan, context)
      validate_fixture_cta(plan, context)
      validate_fixture_qa(plan, context)
    end
  end

  def validate_slot_rules(data, context)
    slot_rules = data["broll_slot_rules"]
    fail_unless(slot_rules.is_a?(Hash), "#{context}: broll_slot_rules must be an object.")
    schema.fetch("slot_types").each do |slot_type|
      rule = slot_rules && slot_rules[slot_type]
      fail_unless(rule.is_a?(Hash), "#{context}: missing broll_slot_rules.#{slot_type}.")
      next unless rule

      fail_unless(rule["preferred_asset_intents"].is_a?(Array) && !rule["preferred_asset_intents"].empty?, "#{context}: #{slot_type} needs preferred_asset_intents.")
    end
  end

  def validate_script_rules(data, context)
    rules = data["script_rules"] || {}
    validate_script_modes(rules, context)
    required = schema.dig("script_rules", "required_labels")
    labels = rules["required_labels"] || []
    required.each do |label|
      fail_unless(labels.include?(label), "#{context}: script_rules.required_labels missing #{label}.")
    end
    expected = product_placement_expectation(data)
    actual = rules["product_placement_pct"] || {}
    validate_equal(actual["min"], expected["min"], "#{context}: product placement min must be #{expected["min"]}.")
    validate_equal(actual["max"], expected["max"], "#{context}: product placement max must be #{expected["max"]}.")
  end

  def product_placement_expectation(data)
    expected = schema.dig("script_rules", "product_placement_pct")
    return expected unless data["brand_id"] == "dapital"

    expected.merge("min" => 45)
  end

  def validate_script_modes(rules, context)
    modes = rules["script_modes"] || {}
    fail_unless(modes.is_a?(Hash), "#{context}: script_rules.script_modes must be an object.")
    return unless modes.is_a?(Hash)

    schema.dig("script_rules", "script_modes").each do |mode|
      mode_rule = modes[mode]
      fail_unless(mode_rule.is_a?(Hash), "#{context}: script_rules.script_modes missing #{mode}.")
      next unless mode_rule.is_a?(Hash)

      %w[semantic_beats rendered_lines].each do |field|
        range = mode_rule[field]
        fail_unless(range.is_a?(Array) && range.length == 2 && range.all? { |value| value.is_a?(Numeric) } && range[0] <= range[1], "#{context}: script mode #{mode}.#{field} needs numeric [min, max].")
      end

      placement = mode_rule["product_placement_pct"]
      fail_unless(placement.is_a?(Hash), "#{context}: script mode #{mode}.product_placement_pct is required.")
      next unless placement.is_a?(Hash)

      min = placement["min"]
      max = placement["max"]
      fail_unless(min.is_a?(Numeric) && max.is_a?(Numeric) && min <= max, "#{context}: script mode #{mode}.product_placement_pct needs numeric min <= max.")
    end
  end

  def validate_broll_defaults(data, context)
    expected = schema.fetch("broll_defaults")
    actual = data["broll_defaults"] || {}
    expected.each do |key, value|
      validate_equal(actual[key], value, "#{context}: broll_defaults.#{key} must be #{value.inspect}.")
    end
  end

  def validate_acquisition_rules(data, context)
    expected = schema.fetch("acquisition_rules")
    actual = data["acquisition_rules"] || {}
    validate_equal(actual["discovery_scope"], expected["discovery_scope"], "#{context}: acquisition_rules.discovery_scope must be #{expected["discovery_scope"]}.")
    validate_equal(actual["default_auto_use"], expected["default_auto_use"], "#{context}: acquisition_rules.default_auto_use must be #{expected["default_auto_use"]}.")
    priority = actual["priority"] || []
    expected.fetch("required_priority_entries").each do |entry|
      fail_unless(priority.include?(entry), "#{context}: acquisition priority missing #{entry}.")
    end
    validate_equal(actual["proof_slots_require_real_source"], true, "#{context}: proof slots must require real source.")
    validate_equal(actual["product_slots_require_approved_brand_asset"], true, "#{context}: product slots must require approved brand assets.")
  end

  def validate_source_policy(data, context)
    expected = schema.fetch("source_policy")
    actual = data["source_policy"] || {}
    expected.each do |key, value|
      validate_equal(actual[key], value, "#{context}: source_policy.#{key} must be #{value.inspect}.")
    end
  end

  def validate_publish_safety(data, context)
    required = schema.dig("publish_safety_metadata", "required_fields")
    fields = data.dig("publish_safety_metadata", "required_fields") || []
    required.each do |field|
      fail_unless(fields.include?(field), "#{context}: publish_safety_metadata.required_fields missing #{field}.")
    end
  end

  def validate_visual_quality_rules(data, context)
    rules = data["visual_quality_rules"]
    fail_unless(rules.is_a?(Hash), "#{context}: visual_quality_rules must be an object.")
    return unless rules.is_a?(Hash)

    schema.dig("visual_quality_rules", "required_fields").each do |field|
      fail_unless(rules.key?(field), "#{context}: visual_quality_rules missing #{field}.")
    end

    distribution = rules["recommended_slot_distribution"] || {}
    schema.dig("visual_quality_rules", "recommended_slot_distribution", "required_slots").each do |slot|
      slot_rule = distribution[slot]
      fail_unless(slot_rule.is_a?(Hash), "#{context}: visual_quality_rules.recommended_slot_distribution missing #{slot}.")
      next unless slot_rule.is_a?(Hash)

      min = slot_rule["min_pct"]
      max = slot_rule["max_pct"]
      fail_unless(min.is_a?(Numeric) && max.is_a?(Numeric) && min <= max, "#{context}: #{slot} distribution needs numeric min_pct <= max_pct.")
    end

    mode_distribution = rules["mode_slot_distribution"] || {}
    fail_unless(mode_distribution.is_a?(Hash), "#{context}: visual_quality_rules.mode_slot_distribution must be an object.")
    if mode_distribution.is_a?(Hash)
      schema.dig("visual_quality_rules", "mode_slot_distribution", "required_modes").each do |mode|
        mode_rule = mode_distribution[mode]
        fail_unless(mode_rule.is_a?(Hash), "#{context}: visual_quality_rules.mode_slot_distribution missing #{mode}.")
        next unless mode_rule.is_a?(Hash)

        schema.dig("visual_quality_rules", "mode_slot_distribution", "required_categories").each do |category|
          category_rule = mode_rule[category]
          fail_unless(category_rule.is_a?(Hash), "#{context}: mode #{mode} missing distribution category #{category}.")
          next unless category_rule.is_a?(Hash)

          min = category_rule["min_pct"]
          max = category_rule["max_pct"]
          fail_unless(min.is_a?(Numeric) && max.is_a?(Numeric) && min <= max, "#{context}: mode #{mode}.#{category} needs numeric min_pct <= max_pct.")
        end
      end
    end

    reuse_rules = rules["broll_reuse_rules"] || {}
    fail_unless(reuse_rules.is_a?(Hash), "#{context}: visual_quality_rules.broll_reuse_rules must be an object.")
    if reuse_rules.is_a?(Hash)
      validate_equal(reuse_rules["require_reuse_reason"], schema.dig("visual_quality_rules", "broll_reuse_rules", "require_reuse_reason"), "#{context}: broll_reuse_rules.require_reuse_reason must be true.")
      allowed = reuse_rules["allowed_reasons"] || []
      schema.dig("visual_quality_rules", "broll_reuse_rules", "required_allowed_reasons").each do |reason|
        fail_unless(allowed.include?(reason), "#{context}: broll_reuse_rules.allowed_reasons missing #{reason}.")
      end
    end

    expected = schema.fetch("visual_quality_rules")
    validate_equal(rules.dig("meme_rules", "max_slots_default"), expected.dig("meme_rules", "max_slots_default"), "#{context}: meme max slots must be #{expected.dig("meme_rules", "max_slots_default")}.")
    validate_equal(rules.dig("meme_rules", "require_reaction_context"), expected.dig("meme_rules", "require_reaction_context"), "#{context}: meme rules must require reaction context.")
    validate_equal(rules.dig("generated_visual_rules", "generated_text_allowed"), false, "#{context}: generated visuals cannot contain text.")
    validate_equal(rules.dig("generated_visual_rules", "fake_ui_allowed"), false, "#{context}: generated visuals cannot use fake UI.")
    validate_equal(rules.dig("generated_visual_rules", "fake_chart_allowed"), false, "#{context}: generated visuals cannot use fake charts.")
    validate_equal(rules.dig("proof_visual_rules", "generated_proof_allowed"), false, "#{context}: generated proof must be false.")
    validate_equal(rules.dig("product_bridge_rules", "generated_product_ui_allowed"), false, "#{context}: generated product UI must be false.")
    validate_equal(rules.dig("cta_visual_rules", "prefer_branded_card"), true, "#{context}: CTA should prefer branded card.")
  end

  def validate_sop_gate_policy(data, context)
    expected = schema.fetch("sop_gate_policy")
    actual = data["sop_gate_policy"] || {}
    validate_equal(actual["mode"], expected["mode"], "#{context}: sop_gate_policy.mode must be #{expected["mode"]}.")
    validate_equal(actual["blocking_enabled"], expected["blocking_enabled"], "#{context}: sop_gate_policy.blocking_enabled must be #{expected["blocking_enabled"]}.")

    expected.fetch("status_actions").each do |status, action|
      validate_equal(actual.dig("status_actions", status), action, "#{context}: sop_gate_policy.status_actions.#{status} must be #{action}.")
    end

    candidates = actual["hard_block_candidates"] || []
    expected.fetch("required_hard_block_candidates").each do |candidate|
      fail_unless(candidates.include?(candidate), "#{context}: sop_gate_policy.hard_block_candidates missing #{candidate}.")
    end
  end

  def validate_no_generated_proof(data, context)
    proof_rule = data.dig("broll_slot_rules", "proof_source") || {}
    intents = proof_rule["preferred_asset_intents"] || []
    fail_unless(!intents.include?("generated_image"), "#{context}: proof_source cannot prefer generated_image.")
    fail_unless(data.dig("source_policy", "generated_visual_can_satisfy_proof") == false, "#{context}: generated visuals cannot satisfy proof.")
  end

  def validate_fixture_lines(plan, context)
    lines = plan["script"]
    fail_unless(lines.is_a?(Array) && !lines.empty?, "#{context}: script must be a non-empty array.")
    return unless lines.is_a?(Array)

    required_fields = schema.dig("fixture_requirements", "required_line_fields")
    lines.each_with_index do |line, index|
      validate_required_fields(line, required_fields, "#{context}: script[#{index}]")
    end
    labels = lines.map { |line| line["label"] }
    schema.dig("script_rules", "required_labels").each do |label|
      fail_unless(labels.include?(label), "#{context}: script missing #{label} line.")
    end
  end

  def validate_fixture_script_mode(plan, context)
    mode = plan["script_mode"]
    fail_unless(schema.dig("script_rules", "script_modes").include?(mode), "#{context}: video_plan.script_mode must be a supported script mode.")
  end

  def validate_fixture_product_placement(plan, context)
    placement = plan["product_placement"] || {}
    pct = placement["first_product_timeline_pct"]
    min = schema.dig("script_rules", "product_placement_pct", "min")
    max = schema.dig("script_rules", "product_placement_pct", "max")
    fail_unless(pct.is_a?(Numeric) && pct >= min && pct <= max, "#{context}: product placement pct must be #{min}-#{max}.")
  end

  def validate_fixture_broll(plan, context)
    broll = plan["broll_plan"] || {}
    validate_equal(broll["density"], schema.dig("broll_defaults", "density"), "#{context}: broll density must be strong_anchor_first.")
    slots = broll["slots"]
    fail_unless(slots.is_a?(Array) && !slots.empty?, "#{context}: broll_plan.slots must be non-empty.")
    return unless slots.is_a?(Array)

    required_fields = schema.dig("fixture_requirements", "required_broll_slot_fields")
    allowed_slots = schema.fetch("slot_types")
    slots.each_with_index do |slot, index|
      validate_required_fields(slot, required_fields, "#{context}: broll_plan.slots[#{index}]")
      fail_unless(allowed_slots.include?(slot["slot_type"]), "#{context}: invalid slot_type #{slot["slot_type"].inspect}.")
      fail_unless(slot["generated_text_allowed"] == false, "#{context}: generated_text_allowed must be false for every B-roll slot.")
      fail_unless(!(slot["slot_type"] == "proof_source" && slot["asset_intent"] == "generated_image"), "#{context}: proof_source cannot use generated_image.")
      allowed_reuse = ["none"] + schema.dig("visual_quality_rules", "broll_reuse_rules", "required_allowed_reasons")
      fail_unless(allowed_reuse.include?(slot["reuse_reason"]), "#{context}: invalid reuse_reason #{slot["reuse_reason"].inspect}.")
    end
  end

  def validate_fixture_acquisition(plan, context)
    acquisition = plan["acquisition_plan"] || {}
    validate_equal(acquisition["discovery_scope"], schema.dig("acquisition_rules", "discovery_scope"), "#{context}: acquisition discovery_scope must be all_web.")
    validate_equal(acquisition["default_auto_use"], schema.dig("acquisition_rules", "default_auto_use"), "#{context}: acquisition default_auto_use must be true.")
    candidates = acquisition["candidates"]
    fail_unless(candidates.is_a?(Array) && !candidates.empty?, "#{context}: acquisition_plan.candidates must be non-empty.")
    return unless candidates.is_a?(Array)

    required_fields = schema.dig("fixture_requirements", "required_candidate_fields")
    candidates.each_with_index do |candidate, index|
      validate_required_fields(candidate, required_fields, "#{context}: acquisition_plan.candidates[#{index}]")
    end
  end

  def validate_fixture_cta(plan, context)
    cta = plan["cta"] || {}
    fail_unless(cta["keyword"].is_a?(String), "#{context}: cta.keyword must be a string.")
    fail_unless(cta["promise"].is_a?(String) && !cta["promise"].empty?, "#{context}: cta.promise is required.")
  end

  def validate_fixture_qa(plan, context)
    status = plan.dig("qa", "status")
    fail_unless(%w[pass needs_review fail].include?(status), "#{context}: qa.status must be pass, needs_review, or fail.")
  end

  def validate_required_fields(data, fields, context)
    fail_unless(data.is_a?(Hash), "#{context}: must be an object.")
    return unless data.is_a?(Hash)

    fields.each do |field|
      fail_unless(data.key?(field), "#{context}: missing #{field}.")
    end
  end

  def validate_min_count(value, minimum, context)
    fail_unless(value.is_a?(Array), "#{context} must be an array.")
    return unless value.is_a?(Array)

    fail_unless(value.length >= minimum, "#{context} must have at least #{minimum}; found #{value.length}.")
  end

  def validate_unique_ids(items, context)
    return unless items.is_a?(Array)

    ids = items.map { |item| item.is_a?(Hash) ? item["id"] : nil }.compact
    fail_unless(ids.length == items.length, "#{context}: every item needs id.")
    duplicates = ids.group_by { |id| id }.select { |_id, values| values.length > 1 }.keys
    fail_unless(duplicates.empty?, "#{context}: duplicate ids #{duplicates.join(", ")}.")
  end

  def validate_equal(actual, expected, message)
    fail_unless(actual == expected, "#{message} Got #{actual.inspect}.")
  end

  def fail_unless(condition, message)
    errors << message unless condition
  end

  def load_yaml(path)
    YAML.load_file(path)
  rescue Psych::SyntaxError => e
    errors << "#{relative(path)}: YAML syntax error: #{e.message}"
    {}
  end

  def print_report
    if errors.empty?
      puts "Playbook validation passed."
      schema.fetch("brands").each do |brand_id|
        data = YAML.load_file(File.join(PLAYBOOK_DIR, "#{brand_id}.yaml"))
        fixture = YAML.load_file(File.join(FIXTURE_DIR, "#{brand_id}.sample.yaml"))
        puts "- #{brand_id}: territories=#{data.fetch("hook_territories").length}, ctas=#{data.dig("cta_library", "comment_keywords").length}, fixture=#{fixture.dig("video_plan", "content_territory")}"
      end
    else
      warn "Playbook validation failed with #{errors.length} issue#{errors.length == 1 ? "" : "s"}:"
      errors.each { |error| warn "- #{error}" }
    end
  end

  def relative(path)
    path.sub("#{ROOT}/", "")
  end
end

Validator.new.run
