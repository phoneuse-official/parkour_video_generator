/**
 * Deprecated fail-closed shim.
 *
 * A quality contract cannot safely be minted onto arbitrary historical text:
 * current production also requires model provenance, a row-specific reserved
 * reference, and the current visual-plan authority. The old implementation
 * wrote G01 on every row, omitted provenance, and returned success when only
 * some rows were approved. Keep the command as an explicit error so no
 * operator or old runbook can create a workbook that merely looks contracted.
 */
async function main(): Promise<number> {
  console.error(
    "mint-workbook-contracts is disabled: contracts and provenance must be created together by scripts/generate-scripts.ts.",
  );
  return 2;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
