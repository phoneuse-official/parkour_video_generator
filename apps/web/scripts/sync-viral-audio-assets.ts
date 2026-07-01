import { copyFile, mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

const repoRoot = path.resolve(__dirname, "..");
const publicAssets = path.join(repoRoot, "public", "assets");

const musicSource = process.env.VIRAL_MUSIC_SOURCE?.trim() ||
  "/Volumes/Mac SSD/YouTube Audio/Selected Tracks 2026-06-30 Batch 2";
const sfxSource = "/Users/abdullaababakre/Documents/Minecraft parkour/audio/kxKCRaAEwAY_sorted_by_use";

const musicTarget = path.join(publicAssets, "music", "selected-tracks");
const sfxTarget = path.join(publicAssets, "sfx", "kxKCRaAEwAY");

function isAudioFile(fileName: string): boolean {
  return /\.(mp3|wav|m4a|aac|ogg)$/i.test(fileName) && !fileName.startsWith("._");
}

function slugFileName(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  const base = path.basename(fileName, ext)
    .normalize("NFKD")
    .replace(/[^\w[\]-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return `${base}${ext}`;
}

async function syncMusic(): Promise<Array<{ source: string; target: string; assetPath: string }>> {
  await mkdir(musicTarget, { recursive: true });
  const entries = await readdir(musicSource, { withFileTypes: true });
  const copied = [];
  for (const entry of entries) {
    if (!entry.isFile() || !isAudioFile(entry.name)) continue;
    const targetName = slugFileName(entry.name);
    const sourcePath = path.join(musicSource, entry.name);
    const targetPath = path.join(musicTarget, targetName);
    await copyFile(sourcePath, targetPath);
    copied.push({
      source: sourcePath,
      target: targetPath,
      assetPath: `assets/music/selected-tracks/${targetName}`,
    });
  }
  return copied.sort((left, right) => left.assetPath.localeCompare(right.assetPath));
}

async function syncSfx(): Promise<Array<{ source: string; target: string; assetPath: string }>> {
  await mkdir(sfxTarget, { recursive: true });
  const categories = await readdir(sfxSource, { withFileTypes: true });
  const copied = [];
  for (const category of categories) {
    if (!category.isDirectory()) continue;
    const sourceDir = path.join(sfxSource, category.name);
    const targetDir = path.join(sfxTarget, category.name);
    await mkdir(targetDir, { recursive: true });
    const files = await readdir(sourceDir, { withFileTypes: true });
    for (const file of files) {
      if (!file.isFile() || !isAudioFile(file.name)) continue;
      const sourcePath = path.join(sourceDir, file.name);
      const targetPath = path.join(targetDir, file.name);
      await copyFile(sourcePath, targetPath);
      copied.push({
        source: sourcePath,
        target: targetPath,
        assetPath: `assets/sfx/kxKCRaAEwAY/${category.name}/${file.name}`,
      });
    }
  }
  return copied.sort((left, right) => left.assetPath.localeCompare(right.assetPath));
}

async function main(): Promise<void> {
  const [music, sfx] = await Promise.all([syncMusic(), syncSfx()]);
  const manifest = {
    generatedAt: new Date().toISOString(),
    musicSource,
    sfxSource,
    music,
    sfx,
  };
  await writeFile(
    path.join(publicAssets, "viral-audio-manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  console.log(`Synced ${music.length} music tracks and ${sfx.length} SFX files.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
