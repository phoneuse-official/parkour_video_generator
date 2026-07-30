# Remix B-roll source masks

The compositor accepts per-frame grayscale alpha masks for source regions that
cannot be represented cleanly by a rectangle or circle. White pixels preserve
the source; black pixels reveal the Minecraft background.

## Manifest

Place `source_mask_manifest.json` in the job work directory. The worker passes
it to the compositor automatically.

```json
{
  "version": 1,
  "tracks": [
    {
      "id": "case_subject_01",
      "directory": "source_masks/case_subject_01",
      "filePattern": "{frame:06d}.png",
      "startFrame": 0,
      "frameOffset": 0,
      "required": true,
      "featherSigmaPx": 0.8
    }
  ]
}
```

`directory` is resolved relative to the manifest. Mask frames may be any
resolution; they are resized to the source-video frame before the selected
region is cropped. `frameOffset` maps an output/source frame index to an
existing mask sequence.

## Plan binding

Bind a planned region to the mask track:

```json
{
  "shape": "rect",
  "x": 0.2,
  "y": 0.15,
  "w": 0.45,
  "h": 0.5,
  "mask_ref": "case_subject_01",
  "mask_required": true
}
```

Use `mask_required: true` for irregular subjects. A missing, unreadable, or
empty required mask fails the render instead of falling back to a dirty
rectangle. Optional masks fall back to the existing geometry path.

For a direct compositor invocation:

```bash
python vendor/Minecraft/compose_case_only_with_minecraft.py \
  ... \
  --mask-manifest /absolute/path/to/source_mask_manifest.json
```

The repository currently contains the mask consumer and fail-closed contract,
not a production mask producer. Until a GPU segmentation/roto sidecar or a
manual correction service writes this manifest and its frames, this path does
not provide new clean-matting capability and must not be counted as enabled in
release claims.
