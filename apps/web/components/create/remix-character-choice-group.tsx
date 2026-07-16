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

type RemixCharacterPortraitProps = {
  character: Character;
  className?: string;
  sizes?: string;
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
    displayTightCleanStewie ? "translateY(-7%) scale(1.26)" : "",
    !displayTightCleanStewie && displayTallCharacter ? "scale(1.04)" : "",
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

export function RemixCharacterPortrait({
  character,
  className,
  sizes = "9rem",
}: RemixCharacterPortraitProps) {
  const [imageState, setImageState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const hasUsablePreview =
    Boolean(character.previewUrl) && imageState !== "error";

  return (
    <span
      className={cn(
        "relative flex aspect-[3/4] w-full items-center justify-center overflow-hidden rounded-[10px] bg-[radial-gradient(circle_at_50%_30%,#283241_0%,#171C24_72%)] text-[#697180] [.light_&]:bg-[radial-gradient(circle_at_50%_28%,#FFFFFF_0%,#EDF1F6_74%)] [.light_&]:text-[#9aa1ad]",
        className,
      )}
    >
      {hasUsablePreview ? (
        <Image
          src={character.previewUrl}
          alt=""
          aria-hidden="true"
          fill
          sizes={sizes}
          unoptimized
          onLoad={() => setImageState("ready")}
          onError={() => setImageState("error")}
          className={cn(
            "object-contain transition-opacity duration-200 motion-reduce:transition-none",
            imageState === "ready" ? "opacity-100" : "opacity-0",
          )}
          style={characterPreviewStyle(character)}
        />
      ) : (
        <>
          <span
            className="absolute inset-x-[14%] bottom-[-20%] aspect-square rounded-full border border-white/[0.08] bg-white/[0.035] [.light_&]:border-white/85 [.light_&]:bg-white/45"
            aria-hidden="true"
          />
          <span className="relative grid h-12 w-12 place-items-center rounded-full border border-white/[0.08] bg-white/[0.035] shadow-[0_12px_30px_rgba(0,0,0,0.18)] [.light_&]:border-white/90 [.light_&]:bg-white/55 [.light_&]:shadow-[0_12px_28px_rgba(68,78,99,0.1)]">
            <UserRound className="h-6 w-6 stroke-[1.5]" aria-hidden="true" />
          </span>
        </>
      )}
      {hasUsablePreview && imageState === "loading" ? (
        <span
          className="absolute inset-0 animate-pulse bg-[#202630] motion-reduce:animate-none [.light_&]:bg-[#e7eaef]"
          aria-hidden="true"
        />
      ) : null}
    </span>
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
    <fieldset className="min-w-0">
      <legend className="sr-only">{title}</legend>
      <div
        className="mb-3 flex items-end justify-between gap-4 border-b border-white/[0.07] pb-3 [.light_&]:border-[#DDE3EA]"
        aria-hidden="true"
      >
        <span className="text-sm font-semibold text-[#F3F5F7] [.light_&]:text-[#18212B]">
          {title}
        </span>
        <span className="shrink-0 text-xs font-medium text-[#9AA3AF] [.light_&]:text-[#687383]">
          {characters.length === 1
            ? t("1 option")
            : t("{n} options", { n: characters.length })}
        </span>
      </div>

      {characters.length > 0 ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {characters.map((character) => {
            const selected = selectedId === character.id;
            return (
              <label
                key={character.id}
                className="block min-w-0 cursor-pointer"
              >
                <input
                  type="radio"
                  name={groupName}
                  value={character.id}
                  checked={selected}
                  onChange={() => onSelect(character.id)}
                  className="peer sr-only"
                />
                <span
                  data-spatial-casting-option
                  className={cn(
                    "relative flex min-w-0 flex-col rounded-[16px] border p-2 text-left transition duration-150 peer-focus-visible:outline-none peer-focus-visible:ring-2 peer-focus-visible:ring-[#6375F5] peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-[#11161D] motion-reduce:transition-none [.light_&]:peer-focus-visible:ring-[#4B5FDD] [.light_&]:peer-focus-visible:ring-offset-white",
                    selected
                      ? "border-[#788AF5]/70 bg-[#6375F5]/[0.075] shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_10px_24px_rgba(0,0,0,0.14)] [.light_&]:border-[#4B5FDD]/55 [.light_&]:bg-white/75 [.light_&]:shadow-[inset_0_1px_0_white,0_10px_24px_rgba(60,72,99,0.1)]"
                      : "border-white/[0.08] bg-[#171B23]/80 hover:border-white/[0.16] hover:bg-[#1A1F29] [.light_&]:border-[#DDE3EA] [.light_&]:bg-white/50 [.light_&]:hover:border-[#B8C1CD] [.light_&]:hover:bg-white/82",
                  )}
                >
                  <RemixCharacterPortrait
                    character={character}
                    className="rounded-[12px]"
                    sizes="(max-width: 640px) 42vw, 9rem"
                  />
                  <span className="mt-2 flex min-w-0 items-start gap-2 px-0.5 pb-0.5">
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 min-h-10 break-words text-[13px] font-semibold leading-5 text-[#F3F5F7] [.light_&]:text-[#18212B] sm:min-h-0 sm:truncate">
                        {character.label}
                      </span>
                      {character.description ? (
                        <span
                          className="mt-0.5 block truncate text-xs leading-4 text-[#9AA3AF] [.light_&]:text-[#687383]"
                          title={character.description}
                        >
                          {character.description}
                        </span>
                      ) : null}
                    </span>
                    <span
                      className={cn(
                        "mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border transition",
                        selected
                          ? "border-[#6375F5] bg-[#6375F5] text-white [.light_&]:border-[#4B5FDD] [.light_&]:bg-[#4B5FDD]"
                          : "border-[#3a414c] text-transparent [.light_&]:border-[#cdd2da]",
                      )}
                      aria-hidden="true"
                    >
                      <Check
                        className={cn(
                          "h-3 w-3 transition duration-150 motion-reduce:transition-none",
                          selected
                            ? "scale-100 opacity-100"
                            : "scale-75 opacity-0",
                        )}
                      />
                    </span>
                  </span>
                </span>
              </label>
            );
          })}
        </div>
      ) : (
        <div className="rounded-[12px] border border-dashed border-[#343b46] bg-[#151920] px-4 py-7 text-center text-xs leading-5 text-[#8d95a3] [.light_&]:border-[#d4d9e1] [.light_&]:bg-[#f8f9fb] [.light_&]:text-[#727a87]">
          {t("Choose both character tracks before generating remix videos.")}
        </div>
      )}
    </fieldset>
  );
}
