export type BackgroundUploadTarget = {
  id: string;
  localPath: string;
  objectPath: string;
  contentType: string;
};

export type SupabaseUploadConfig =
  | {
      ok: true;
      projectUrl: string;
      serviceRoleKey: string;
      bucket: string;
    }
  | {
      ok: false;
      missing: string[];
    };

export const DEFAULT_SUPABASE_BACKGROUND_BUCKET = "minecraft_parkour_backgrounds";

export const BACKGROUND_UPLOAD_TARGETS: BackgroundUploadTarget[] = [
  {
    id: "background-201",
    localPath: "public/generated/backgrounds/background-201.mp4",
    objectPath: "backgrounds/background-201.mp4",
    contentType: "video/mp4",
  },
  {
    id: "background-202",
    localPath: "public/generated/backgrounds/background-202.mp4",
    objectPath: "backgrounds/background-202.mp4",
    contentType: "video/mp4",
  },
  {
    id: "background-203",
    localPath: "public/generated/backgrounds/background-203.mp4",
    objectPath: "backgrounds/background-203.mp4",
    contentType: "video/mp4",
  },
  {
    id: "background-204",
    localPath: "public/generated/backgrounds/background-204.mp4",
    objectPath: "backgrounds/background-204.mp4",
    contentType: "video/mp4",
  },
];

type SupabaseUploadEnv = Record<string, string | undefined> & {
  NEXT_PUBLIC_SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SUPABASE_BACKGROUND_BUCKET?: string;
};

function encodeStoragePath(path: string): string {
  return path
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

export function resolveSupabaseUploadConfig(env: SupabaseUploadEnv): SupabaseUploadConfig {
  const projectUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, "") ?? "";
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  const missing = [
    projectUrl ? "" : "NEXT_PUBLIC_SUPABASE_URL",
    serviceRoleKey ? "" : "SUPABASE_SERVICE_ROLE_KEY",
  ].filter(Boolean);

  if (missing.length > 0) {
    return { ok: false, missing };
  }

  return {
    ok: true,
    projectUrl,
    serviceRoleKey,
    bucket: env.SUPABASE_BACKGROUND_BUCKET?.trim() || DEFAULT_SUPABASE_BACKGROUND_BUCKET,
  };
}

export function buildSupabaseUploadUrl(params: {
  projectUrl: string;
  bucket: string;
  objectPath: string;
}): string {
  return `${params.projectUrl.replace(/\/+$/, "")}/storage/v1/object/${encodeURIComponent(
    params.bucket,
  )}/${encodeStoragePath(params.objectPath)}`;
}

export function buildSupabasePublicUrl(params: {
  projectUrl: string;
  bucket: string;
  objectPath: string;
}): string {
  return `${params.projectUrl.replace(/\/+$/, "")}/storage/v1/object/public/${encodeURIComponent(
    params.bucket,
  )}/${encodeStoragePath(params.objectPath)}`;
}
