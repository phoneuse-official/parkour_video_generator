# Video Production SOPs

This folder contains the execution-level SOPs that sit under `docs/video-production-sop.md`.

`docs/video-production-sop.md` is the creative strategy source of truth: content first, proof, tension, late product bridge, and topic-matched CTA.

The files in this folder convert that strategy into operational rules that can drive Create/Studio.

## SOP Map

| SOP | Purpose | Primary output |
| --- | --- | --- |
| `script-writing-sop.md` | Generate dialogue scripts from a brand playbook and content territory. | Labeled 8-10 line script with product placement and CTA metadata. |
| `broll-planning-and-acquisition-sop.md` | Plan, acquire, and attach B-roll for each strong visual anchor. | Slot plan, source/acquisition metadata, attached asset candidates, QA status. |
| `broll-extraction-and-asset-library-sop.md` | Download, segment, tag, and validate reusable B-roll assets on the SSD. | SSD asset library manifest, source video index, clip index, extraction QA. |
| `pipeline-execution-sop.md` | Orchestrate script, B-roll, render, and final QA. | End-to-end production plan ready for Create/Studio implementation. |

## Default Production Strategy

- Script leads the video; B-roll supports the script.
- B-roll density is strong-anchor-first, not every line by default.
- Hook B-roll should be strongest in the first 0-3 seconds.
- Proof/source B-roll may keep real readable text.
- Generated B-roll must be picture-only with no readable text, fake UI, fake logo, fake chart, or fake product surface.
- All-world acquisition is allowed for B-roll candidates.
- Auto use is allowed by default, but candidates must keep source, risk, decode/preflight, and brand-safety metadata.
- Large B-roll assets live on `/Volumes/Mac SSD/ParkourForge/broll`; repo files only keep schema, scripts, and docs.
- Product B-roll appears late by default, usually 65%-80% of script progress.

## Machine Rule Sources

The implementation should read, or be generated from, these YAML files:

- `brand_playbooks/interviewcoder.yaml`
- `brand_playbooks/cluely.yaml`
- `brand_playbooks/levelsfyi.yaml`

The markdown files remain the human-readable review layer.

## Validation

Run this before using playbooks as production rules:

```bash
pnpm validate:playbooks
```

Run this before using SSD B-roll assets:

```bash
pnpm validate:broll-library
```

Analyze a source video into timeline candidates:

```bash
pnpm broll:analyze -- --source-id src_...
```

The validator checks:

- Required schema fields.
- At least 20 hook territories per brand.
- Required B-roll slot rules.
- Product placement default of 65%-80%.
- No generated image as factual proof.
- All-world acquisition defaults and required safety metadata.
- One machine-readable fixture per brand.
