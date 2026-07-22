import { redirect } from "next/navigation";

export default function ProductionPage() {
  redirect("/create?mode=production");
}
