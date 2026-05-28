import type { NextConfig } from "next";

const basePath = process.env.NEXT_BASE_PATH || "";

const nextConfig: NextConfig = {
  basePath: basePath || undefined,
  outputFileTracingRoot: __dirname,
  serverExternalPackages: [
    "@remotion/bundler",
    "@remotion/renderer",
    "esbuild",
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
        ignored: [
          "**/.next/**",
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
