import { redirect } from "next/navigation";

export default function SearchPage() {
  // /search has no page of its own; send operators to /create, the real entry point.
  redirect("/create");
}
