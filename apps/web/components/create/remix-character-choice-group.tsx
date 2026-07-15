"use client";

import { type CSSProperties, useState } from "react";
import Image from "next/image";
import { Check } from "lucide-react";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Character } from "@/types";

const TEXT_PRESERVING_RIGHT_CHARACTER_PATTERN =
  /interviewcoder|cluely|dapital/i;

type RemixCharacterChoiceGroupProps = {
  title: string;
  characters: Character[];
  selectedId: string;
  onSelect: (characterId: string) => void;
};

function characterPreviewStyle(character: Character): CSSProperties {
  const textPreservingRightCharacter =
    character.slot === "right" &&
    TEXT_PRESERVING_RIGHT_CHARACTER_PATTERN.test(
      `${character.id} ${character.label} ${character.assetPath} ${character.description}`,
    );
  const displayTightCleanStewie = /stewie_clean|stewie_cutout_clean/i.test(
    `${character.id} ${character.assetPath}`,
  );
  const displayTallCharacter = /nano|peter/i.test(
    `${character.id} ${character.label} ${character.assetPath}`,
  );
  const transformParts = [
    character.slot === "right" && !textPreservingRightCharacter
      ? "scaleX(-1)"
      : "",
    displayTightCleanStewie ? "translateY(-10%) scale(1.34)" : "",
    !displayTightCleanStewie && displayTallCharacter ? "scale(1.05)" : "",
  ].filter(Boolean);

  return {
    objectPosition:
      displayTightCleanStewie || displayTallCharacter
        ? "center bottom"
        : "center center",
    transform: transformParts.length > 0 ? transformParts.join(" ") : undefined,
    transformOrigin: "center",
  };
}

function CharacterPreviewImage({
  character,
  compact = false,
}: {
  character: Character;
  compact?: boolean;
}) {
  const [settled, setSettled] = useState(false);
  const showSkeleton = Boolean(character.previewUrl) && !settled;

  return (
    <div
      className={cn(
        "relative flex items-center justify-center overflow-hidden rounded-md border border-border/70 bg-muted/60",
        compact ? "h-16 w-20 shrink-0" : "h-28 w-full",
        showSkeleton && "animate-pulse bg-muted",
      )}
    >
      {character.previewUrl ? (
        <Image
          src={character.previewUrl}
          alt=""
          aria-hidden="true"
          fill
          sizes="(min-width: 640px) 12rem, 50vw"
          unoptimized
          onLoad={() => setSettled(true)}
          onError={() => setSettled(true)}
          className={cn(
            "object-contain transition-opacity duration-300",
            settled ? "opacity-100" : "opacity-0",
          )}
          style={characterPreviewStyle(character)}
        />
      ) : null}
    </div>
  );
}

export function RemixCharacterChoiceGroup({
  title,
  characters,
  selectedId,
  onSelect,
}: RemixCharacterChoiceGroupProps) {
  const t = useT();
  const onlyCharacter = characters.length === 1 ? characters[0] : undefined;
  const onlyCharacterSelected = onlyCharacter?.id === selectedId;

  return (
    <div className="min-w-0">
      <div className="mb-3 flex items-center justify-between gap-3 border-b border-border/70 pb-2">
        <div className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
          {title}
        </div>
        <div className="text-xs font-medium text-muted-foreground">
          {characters.length === 1
            ? t("1 option")
            : t("{n} options", { n: characters.length })}
        </div>
      </div>
      {onlyCharacter ? (
        <button
          type="button"
          onClick={() => onSelect(onlyCharacter.id)}
          aria-pressed={onlyCharacterSelected}
          className={cn(
            "flex w-full max-w-md items-center gap-3 rounded-lg border p-2.5 text-left text-sm transition",
            onlyCharacterSelected
              ? "border-blue-500 bg-blue-500/10 text-blue-400 shadow-[0_0_0_1px_rgba(59,130,246,0.35)]"
              : "border-border bg-background hover:border-muted-foreground/40 hover:bg-muted/60",
          )}
        >
          <CharacterPreviewImage character={onlyCharacter} compact />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium leading-5">
              {onlyCharacter.label}
            </span>
            <span className="line-clamp-2 text-xs leading-4 text-muted-foreground">
              {onlyCharacter.description}
            </span>
          </span>
          <span
            className={cn(
              "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-white",
              onlyCharacterSelected
                ? "border-blue-400 bg-blue-500"
                : "border-border bg-muted text-transparent",
            )}
            aria-hidden="true"
          >
            <Check className="h-3.5 w-3.5" />
          </span>
        </button>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {characters.map((character) => {
            const selected = selectedId === character.id;
            return (
              <button
              key={character.id}
              type="button"
              onClick={() => onSelect(character.id)}
              aria-pressed={selected}
                className={cn(
                  "group relative flex min-h-[178px] min-w-0 flex-col overflow-hidden rounded-lg border p-2.5 text-left text-sm transition",
                  selected
                    ? "border-blue-500 bg-blue-500/10 text-blue-400 shadow-[0_0_0_1px_rgba(59,130,246,0.35)]"
                    : "border-border bg-background hover:border-muted-foreground/40 hover:bg-muted/60",
                )}
              >
                <span
                  className={cn(
                    "absolute right-2 top-2 z-10 inline-flex h-5 w-5 items-center justify-center rounded-full border text-white transition",
                    selected
                      ? "border-blue-400 bg-blue-500 opacity-100"
                      : "border-transparent bg-transparent opacity-0",
                  )}
                  aria-hidden="true"
                >
                  <Check className="h-3 w-3" />
                </span>
                <CharacterPreviewImage character={character} />
                <div className="mt-2 min-w-0">
                  <div className="truncate font-medium leading-5">
                    {character.label}
                  </div>
                  <div className="line-clamp-2 text-xs leading-4 text-muted-foreground">
                    {character.description}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
