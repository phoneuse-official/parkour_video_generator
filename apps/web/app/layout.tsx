import type { Metadata } from "next";
import "./globals.css";
import { Toaster } from "sonner";
import { ThemeProvider } from "@/components/layout/theme-provider";

export const metadata: Metadata = {
  title: "ParkourForge - Minecraft Parkour Video Studio",
  description: "Create Minecraft parkour shorts with script generation, remix rendering, discovery, and Remotion previews.",
  icons: { icon: "/favicon.ico" },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full" suppressHydrationWarning>
      <body className="min-h-full flex flex-col bg-background text-foreground">
        <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false}>
          {children}
          <Toaster
            position="bottom-right"
            toastOptions={{
              className: "!bg-card !border-border !text-foreground",
            }}
          />
        </ThemeProvider>
      </body>
    </html>
  );
}
