import type { NextConfig } from "next";

const basePath = process.env.NEXT_BASE_PATH || "";

const nextConfig: NextConfig = {
  basePath: basePath || undefined,
  // Keep the dev-tools indicator off the sidebar footer (avatar + Creator label).
  devIndicators: {
    position: "bottom-right",
  },
  outputFileTracingRoot: __dirname,
  serverExternalPackages: [
    "@remotion/bundler",
    "@remotion/renderer",
    "esbuild",
    "googleapis",
  ],
  experimental: {
    cpus: 2,
  },
  turbopack: {
    root: __dirname,
  },
  webpack(config, { dev }) {
    if (dev) {
      config.watchOptions = {
        ...(config.watchOptions || {}),
        // Polling avoids EMFILE watcher failures on large monorepos/macOS.
        poll: 1000,
        aggregateTimeout: 300,
        ignored: [
          "**/.next/**",
          "**/backgrounds/**",
          "**/public/generated/**",
          "**/.venv/**",
          "**/services/**/runtime/**",
          "**/services/**/.runtime/**",
          "**/vendor/**",
          "**/node_modules/**",
        ],
      };
    }
    return config;
  },
  async rewrites() {
    return [
      {
        source: "/api/worker/:path*",
        destination: `${process.env.VIDEO_WORKER_BASE || "http://localhost:8789"}/api/:path*`,
      },
    ];
  },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "**" },
      { protocol: "http", hostname: "localhost" },
    ],
  },
};

export default nextConfig;
