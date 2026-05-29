import { TopBar } from "@/components/layout/top-bar";
import { RemixVideoPanel } from "@/components/create/remix-video-panel";

export default function RemixPage() {
  return (
    <main className="min-h-screen">
      <TopBar title="Remix" subtitle="Source video to Minecraft parkour render" />
      <div className="mx-auto max-w-7xl p-6">
        <RemixVideoPanel />
      </div>
    </main>
  );
}
