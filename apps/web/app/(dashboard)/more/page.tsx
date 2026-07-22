import Link from "next/link";
import { Compass, Gauge, Images, Settings } from "lucide-react";

import { TranslatedText } from "@/components/i18n/translated-text";

const destinations = [
  {
    href: "/discovery",
    label: "Ideas",
    description: "Find source angles and promising topics.",
    icon: Compass,
  },
  {
    href: "/create?mode=production",
    label: "Automation",
    description: "Run recurring and high-volume production batches.",
    icon: Gauge,
  },
  {
    href: "/publishing-assets",
    label: "Publishing Assets",
    description: "Prepare account identities, captions, and posting packages.",
    icon: Images,
  },
  {
    href: "/settings",
    label: "Settings",
    description: "Check providers, storage, runtime paths, and diagnostics.",
    icon: Settings,
  },
];

export default function MorePage() {
  return (
    <main data-spatial-page className="min-h-screen bg-transparent px-4 py-6 text-[#F3F5F7] [.light_&]:text-[#202630] sm:px-6 xl:px-8">
      <div className="mx-auto flex max-w-[1120px] flex-col gap-6">
        <header data-spatial-page-header>
          <h1 className="text-[28px] font-semibold tracking-[-0.025em]"><TranslatedText value="More" /></h1>
          <p className="mt-1.5 text-sm text-[#A4ADB8] [.light_&]:text-[#526071]">
            <TranslatedText value="Ideas, automation, publishing tools, and system settings." />
          </p>
        </header>
        <section className="grid gap-3 sm:grid-cols-2">
          {destinations.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              data-spatial-surface="content"
              data-spatial-lift
              className="group flex min-h-32 items-start gap-4 rounded-[20px] border border-white/[0.1] p-5 transition hover:bg-white/[0.035] [.light_&]:border-black/[0.1] [.light_&]:hover:bg-white/65"
            >
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-[14px] border border-white/[0.1] text-[#9FACFF] [.light_&]:border-black/[0.1] [.light_&]:text-[#4E63C6]">
                <item.icon className="h-5 w-5" />
              </span>
              <span className="min-w-0">
                <span className="block text-base font-semibold"><TranslatedText value={item.label} /></span>
                <span className="mt-1.5 block text-sm leading-6 text-[#A4ADB8] [.light_&]:text-[#526071]">
                  <TranslatedText value={item.description} />
                </span>
              </span>
            </Link>
          ))}
        </section>
      </div>
    </main>
  );
}
