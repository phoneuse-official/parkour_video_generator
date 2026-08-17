# Remix run contract

This contract records the operator strategy effective 2026-08-16.

## Required choices per run

Every new Remix run has two independent identity inputs:

1. `Peter asset`: the exact company Peter used by the master and every variant, for example `peter_interviewcoder` or `peter_cluely`.
2. `Hard ad`: either no hard ad or one explicit hard-ad asset ID.

Selecting a company Peter must never imply a hard ad. Selecting a hard ad must never change the Peter asset. A variant top-up inherits only the master contract and must not inherit an unrelated selection from another create form.

The current operating default is `peter_interviewcoder` with no hard ad. The operator will explicitly state when a future run should use a hard ad and which company's Peter asset it should use. Existing queued or completed jobs retain their creation-time contract; they are never rewritten in place to follow a later strategy.

## Library hand-over

Remix inventory remains fungible posting inventory in deterministic packs of 65, but pack membership is partitioned by exact Peter asset before pack boundaries are assigned. InterviewCoder Peter and Cluely Peter videos therefore cannot appear in the same publishing pack. Download receipts continue to remove delivered rows before packing, and source-master lineage remains searchable metadata.

Every newly synchronized Remix artifact records its selected character IDs, exact Peter asset, whether a hard ad was present, and the explicit hard-ad ID when present. Historical artifacts without provable character metadata remain in an `Unclassified Peter` partition rather than being guessed into a company pack.

