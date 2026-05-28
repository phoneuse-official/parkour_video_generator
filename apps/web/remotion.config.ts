import { Config } from "@remotion/cli/config";
import path from "node:path";

Config.setVideoImageFormat("jpeg");
Config.setPixelFormat("yuv420p");
Config.setCodec("h264");

// Remotion's webpack bundler doesn't inherit TypeScript's path aliases from
// tsconfig.json. Our Remotion components (MainComposition, Root, CharacterLayer)
// import from "@/lib/types" and "@/config/characters" using the Next.js-style
// alias, so we register it here manually. Without this, the CLI render fails
// with "Module not found: Can't resolve '@/config/characters'".
Config.overrideWebpackConfig((current) => ({
  ...current,
  resolve: {
    ...current.resolve,
    alias: {
      ...(current.resolve?.alias ?? {}),
      "@": path.join(process.cwd()),
    },
  },
}));
