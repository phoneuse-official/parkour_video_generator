# Self-improving content loop (internal draft)

This draft records the product boundary for future planning. It is not a Views
Enterprise integration or a performance-optimization implementation. Account
onboarding and account-performance reporting belong to Views Enterprise and
are intentionally not duplicated here.

## Current product boundary

- ParkourForge has no account CSV import surface.
- ParkourForge has no performance-metrics CSV import surface or performance
  dashboard.
- No Views Enterprise connector or public learning-event ingestion API is part
  of the current scope.
- A future integration contract will be designed separately when both systems
  are ready; the internal tables are not that contract.

## Current publishing flow

1. A QA-pass render is assigned to a publishing account.
2. ParkourForge generates and reserves account-specific publishing copy.
3. Packaging requires a reserved caption/hashtag asset.
4. ParkourForge records provenance for its own generated assets and publishing
   decisions.
5. Outcome ingestion and cross-system joins are deferred.

Generation history is immutable. New recommendations should create new events
or prompt versions rather than rewriting historical decisions.

There is no new views-scoring model, Enterprise data consumer, recommendation
engine, or experiment system in the current change. Those decisions are
deferred until the cross-system contract is designed.

## Copy uniqueness contract

- Caption bodies are normalized and exact duplicates are rejected across the
  complete publishing network.
- A full hashtag set cannot repeat on the same account.
- A new hashtag set may overlap at most 70% (Jaccard similarity) with any of
  the account's 30 most recent sets.
- Individual stable niche and brand hashtags may repeat. Requiring every
  individual hashtag to be globally unique would quickly replace useful search
  tags with low-value invented tags.
- Copy reservations are bound to one publication task and become `used` when
  the task is marked posted.

## Company character and avatar contract

- Avatar generation may use only a branded Peter or Stewie that already exists
  in the company's character workflow. Generic character assets are never a
  fallback.
- An account record can persist `avatarCharacter` (`peter` or `stewie`) and the
  more precise `avatarCharacterId`. The publishing console lists approved
  company roles discovered from the character workflow; it does not onboard
  or import accounts.
- The image model generates only the vertical-specific square background. The
  approved transparent character cutout is then composited as a locked
  foreground layer. The model never redraws the clothing, logo, wordmark, or
  character props.
- The stored avatar record includes the character ID, source path, source hash,
  clothing contract, background prompt, placement transform, and brand-lock
  mode for audit and future learning joins.
- Generation fails closed if the requested company role does not exist or is
  not a transparent cutout. For example, Dapital currently has an approved
  Dapital Peter; Dapital Stewie becomes selectable only after its branded asset
  is created through the workflow.
