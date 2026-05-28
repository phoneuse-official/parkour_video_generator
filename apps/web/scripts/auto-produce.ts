import { runAutoProduce } from "@/lib/autoProduceClient";

type CompanyId = "interviewcoder" | "cluely" | "luel";

function argValue(name: string): string | undefined {
  return process.argv
    .slice(2)
    .find((arg) => arg.startsWith(`--${name}=`))
    ?.split("=")
    .slice(1)
    .join("=");
}

function companyArg(): CompanyId {
  const value = argValue("company");
  if (value === "cluely" || value === "luel") {
    return value;
  }
  return "interviewcoder";
}

async function main() {
  const result = await runAutoProduce({
    baseUrl: argValue("base-url") ?? process.env.AUTO_PRODUCE_BASE_URL ?? "http://localhost:3000",
    companyId: companyArg(),
    limit: Number(argValue("limit") ?? process.env.AUTO_PRODUCE_LIMIT ?? 3),
    variantsPerCandidate: Number(
      argValue("variants") ?? process.env.AUTO_PRODUCE_VARIANTS_PER_CANDIDATE ?? 1,
    ),
    scanFirst: !process.argv.includes("--no-scan"),
    renderQuality: argValue("quality") === "draft" ? "draft" : "final",
  });

  console.log(JSON.stringify(result, null, 2));
  process.exit(result.errors.length > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
