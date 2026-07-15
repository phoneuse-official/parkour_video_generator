"use client";

import { type CSSProperties, useId, useState } from "react";
import Image from "next/image";
import { Check, UserRound } from "lucide-react";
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

function CharacterPreviewImage({ character }: { character: Character }) {
  const [settled, setSettled] = useState(false);
  const showSkeleton = Boolean(character.previewUrl) && !settled;

  return (
    <div
      className={cn(
        "relative flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-lg bg-white/[0.045] text-zinc-600 [.light_&]:bg-zinc-100 [.light_&]:text-zinc-400",
        showSkeleton && "animate-pulse bg-muted",
      )}
    >
      {character.previewUrl ? (
        <Image
          src={character.previewUrl}
          alt=""
          aria-hidden="true"
          fill
          sizes="11rem"
          unoptimized
          onLoad={() => setSettled(true)}
          onError={() => setSettled(true)}
          className={cn(
            "object-contain transition-opacity duration-300",
            settled ? "opacity-100" : "opacity-0",
          )}
          style={characterPreviewStyle(character)}
        />
      ) : (
        <UserRound className="h-6 w-6" aria-hidden="true" />
      )}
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
  const groupName = useId();

  return (
    <fieldset className="relative min-w-0">
      <legend className="mb-3 block w-full border-b border-white/[0.08] pb-2 text-xs font-semibold uppercase tracking-[0.16em] text-zinc-400 [.light_&]:border-zinc-200/70 [.light_&]:text-zinc-500">
        <span>
          {title}
        </span>
        {characters.length > 1 ? (
          <span className="absolute right-0 top-0 text-[11px] font-medium normal-case tracking-normal text-zinc-500 [.light_&]:text-zinc-400">
            {t("{n} options", { n: characters.length })}
          </span>
        ) : null}
      </legend>
      {characters.length > 0 ? (
        <div
          className={cn(
            "grid gap-3",
            characters.length === 1
              ? "mx-auto max-w-44 grid-cols-1"
              : "grid-cols-2",
          )}
        >
          {characters.map((character) => {
            const selected = selectedId === character.id;
            return (
              <label key={character.id} className="block min-w-0 cursor-pointer">
                <input
                  type="radio"
                  name={groupName}
                  value={character.id}
                  checked={selected}
                  onChange={() => onSelect(character.id)}
                  aria-label={character.label}
                  className="peer sr-only"
                />
                <span
                  className={cn(
                    "relative flex min-h-[164px] min-w-0 flex-col overflow-hidden rounded-xl border p-2.5 text-left text-sm transition duration-200 peer-focus-visible:outline-none peer-focus-visible:ring-2 peer-focus-visible:ring-blue-500 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-background",
                    selected
                      ? "border-blue-500/60 bg-blue-500/[0.07] ring-1 ring-blue-500/15 [.light_&]:bg-blue-50/70"
                      : "border-white/[0.08] bg-white/[0.025] hover:border-white/[0.15] hover:bg-white/[0.045] [.light_&]:border-zinc-200/80 [.light_&]:bg-white [.light_&]:hover:border-zinc-300 [.light_&]:hover:bg-zinc-50",
                  )}
                >
                  <span
                    className={cn(
                      "absolute right-4 top-4 z-10 inline-flex h-5 w-5 items-center justify-center rounded-full border text-white shadow-sm transition",
                      selected
                        ? "border-blue-500 bg-blue-600 opacity-100"
                        : "border-transparent bg-transparent opacity-0",
                    )}
                    aria-hidden="true"
                  >
                    <Check className="h-3 w-3" />
                  </span>
                  <CharacterPreviewImage character={character} />
                  <span className="mt-2 min-w-0 px-0.5">
                    <span className="block truncate font-semibold leading-5 text-zinc-100 [.light_&]:text-zinc-900">
                      {character.label}
                    </span>
                    {character.description ? (
                      <span
                        className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-zinc-400 [.light_&]:text-zinc-500"
                        title={character.description}
                      >
                        {character.description}
                      </span>
                    ) : null}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-white/[0.1] px-3 py-5 text-center text-xs text-zinc-400 [.light_&]:border-zinc-200 [.light_&]:text-zinc-500">
          {t("Choose both character tracks before generating remix videos.")}
        </div>
      )}
    </fieldset>
  );
}
