"use client";

import { useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Check, ChevronRight, UserRound } from "lucide-react";
import {
  RemixCharacterChoiceGroup,
  RemixCharacterPortrait,
} from "@/components/create/remix-character-choice-group";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { Character } from "@/types";

export type RemixCharacterStageProps = {
  selectedSourceCount: number;
  leftCharacters: Character[];
  peterCharacters: Character[];
  selectedLeftCharacterId: string;
  selectedPeterCharacterId: string;
  onSelect: (id: string) => void;
};

type CastingSlotProps = {
  title: string;
  characters: Character[];
  selectedId: string;
  onSelect: (id: string) => void;
};

function removeStepNumber(value: string): string {
  return value.replace(/^\d+\.\s*/, "");
}

function CastingSlotContent({
  title,
  character,
  optionCount,
  editable,
}: {
  title: string;
  character: Character | null;
  optionCount: number;
  editable: boolean;
}) {
  const t = useT();
  const optionLabel =
    optionCount === 1 ? t("1 option") : t("{n} options", { n: optionCount });

  return (
    <span className="relative block overflow-hidden rounded-[14px]">
      <span className="relative block">
        {character ? (
          <RemixCharacterPortrait
            key={character.id}
            character={character}
            className="rounded-[14px]"
            sizes="(max-width: 640px) 40vw, 10rem"
          />
        ) : (
          <span className="relative flex aspect-[3/4] w-full items-center justify-center overflow-hidden rounded-[14px] bg-[radial-gradient(circle_at_50%_22%,#2A3342_0%,#171B23_66%,#101319_100%)] text-[#7C8797] [.light_&]:bg-[radial-gradient(circle_at_50%_22%,#FFFFFF_0%,#EDF0F5_67%,#E4E8EF_100%)] [.light_&]:text-[#8B95A4]">
            <span className="absolute inset-x-[16%] bottom-[-18%] aspect-square rounded-full border border-white/[0.08] bg-white/[0.035] [.light_&]:border-white/90 [.light_&]:bg-white/45" aria-hidden="true" />
            <span className="relative grid h-12 w-12 place-items-center rounded-full border border-white/[0.08] bg-white/[0.035] shadow-[0_12px_32px_rgba(0,0,0,0.18)] [.light_&]:border-white/90 [.light_&]:bg-white/55 [.light_&]:shadow-[0_12px_30px_rgba(68,78,99,0.1)]">
              <UserRound className="h-6 w-6 stroke-[1.5]" aria-hidden="true" />
            </span>
          </span>
        )}
        {character ? (
          <span className="absolute right-2.5 top-2.5 grid h-6 w-6 place-items-center rounded-full border border-[#8E9AFF] bg-[#6375F5] text-white shadow-[0_4px_14px_rgba(75,68,170,0.28)] [.light_&]:border-[#4B5FDD] [.light_&]:bg-[#4B5FDD]">
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
        ) : null}
      </span>
      <span
        data-spatial-casting-caption
        className="absolute inset-x-2 bottom-2 flex min-w-0 items-center gap-2 rounded-[11px] border border-white/[0.12] bg-[#0B0E14]/72 px-3 py-2 text-left text-white shadow-[0_8px_24px_rgba(0,0,0,0.28)] backdrop-blur-xl [.light_&]:border-white/75 [.light_&]:bg-white/72 [.light_&]:text-[#171A21]"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[11px] font-medium leading-4 tracking-[0.01em] text-white/75 [.light_&]:text-[#536070]">
            {title}
          </span>
          <span className="block truncate text-sm font-semibold leading-5">
            {character?.label ?? title}
          </span>
          <span className="block truncate text-[11px] leading-4 text-white/70 [.light_&]:text-[#536070]">
            {optionLabel}
          </span>
        </span>
        {editable ? (
          <ChevronRight
            className="h-4 w-4 shrink-0 text-[#A9B4FF] transition-transform group-hover:translate-x-0.5 motion-reduce:transform-none [.light_&]:text-[#4B5FDD]"
            aria-hidden="true"
          />
        ) : null}
      </span>
    </span>
  );
}

function CastingSlot({
  title,
  characters,
  selectedId,
  onSelect,
}: CastingSlotProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const dialogContentRef = useRef<HTMLDivElement>(null);
  const selectedCharacter =
    characters.find((character) => character.id === selectedId) ?? null;
  const editable = characters.length > 1;
  const slotClassName = cn(
    "group block w-full min-w-0 rounded-[18px] border p-2",
    selectedCharacter
      ? "border-[#7889F5]/50 bg-[#151923] shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_12px_28px_rgba(0,0,0,0.16)] [.light_&]:border-[#5369DB]/28 [.light_&]:bg-white/78 [.light_&]:shadow-[inset_0_1px_0_white,0_12px_28px_rgba(64,75,98,0.09)]"
      : "border-dashed border-[#353c47] bg-[#13171d] [.light_&]:border-[#cfd5de] [.light_&]:bg-[#f8f9fb]",
  );

  if (!editable) {
    return (
      <div data-spatial-casting-card className={slotClassName}>
        <CastingSlotContent
          title={title}
          character={selectedCharacter}
          optionCount={characters.length}
          editable={false}
        />
      </div>
    );
  }

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button
          data-spatial-lift
          data-spatial-casting-card
          type="button"
          className={cn(
            slotClassName,
            "cursor-pointer text-left transition duration-150 hover:border-[#7F91FA]/65 hover:bg-[#181D27] motion-reduce:transform-none motion-reduce:transition-none [.light_&]:hover:border-[#4B5FDD]/45 [.light_&]:hover:bg-white/90",
          )}
          aria-label={t("Select {title}", {
            title: selectedCharacter
              ? `${title}: ${selectedCharacter.label}`
              : title,
          })}
        >
          <CastingSlotContent
            title={title}
            character={selectedCharacter}
            optionCount={characters.length}
            editable
          />
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay data-spatial-overlay className="fixed inset-0 z-50 bg-[#05070A]/72 backdrop-blur-sm motion-reduce:backdrop-blur-none" />
        <Dialog.Content
          data-spatial-surface="thick"
          data-spatial-popover
          ref={dialogContentRef}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            window.requestAnimationFrame(() => {
              dialogContentRef.current
                ?.querySelector<HTMLElement>(
                  'input[type="radio"]:checked, input[type="radio"], button',
                )
                ?.focus();
            });
          }}
          className="fixed inset-x-2 bottom-2 z-50 grid max-h-[calc(100dvh-1rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden rounded-[24px] border border-white/[0.1] bg-[#11161D]/90 px-4 pt-4 text-[#F3F5F7] shadow-[0_-20px_60px_rgba(0,0,0,0.45)] outline-none [.light_&]:border-white/90 [.light_&]:bg-white/85 [.light_&]:text-[#18212B] sm:bottom-auto sm:left-1/2 sm:right-auto sm:top-1/2 sm:w-[min(92vw,42rem)] sm:max-h-[88dvh] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-[24px] sm:p-5"
        >
          <div className="mb-5">
            <div className="min-w-0">
              <Dialog.Title className="text-base font-semibold tracking-[-0.01em]">
                {t("Select {title}", { title })}
              </Dialog.Title>
              <Dialog.Description className="mt-1 max-w-lg text-sm leading-5 text-[#8993A1] [.light_&]:text-[#687383]">
                {characters.length === 1
                  ? t("1 option")
                  : t("{n} options", { n: characters.length })}
              </Dialog.Description>
            </div>
          </div>
          <div className="min-h-0 overflow-y-auto overscroll-contain pb-4">
            <RemixCharacterChoiceGroup
              title={title}
              characters={characters}
              selectedId={selectedId}
              onSelect={onSelect}
            />
          </div>
          <div className="flex justify-end border-t border-white/[0.07] bg-transparent py-4 [.light_&]:border-[#DDE3EA] sm:mt-5 sm:pb-0">
            <Dialog.Close asChild>
              <button
                data-spatial-primary
                type="button"
                className="inline-flex h-11 items-center justify-center rounded-[11px] bg-[#6375F5] px-5 text-sm font-semibold text-white transition hover:bg-[#7383F7] motion-reduce:transition-none [.light_&]:bg-[#4B5FDD] lg:h-9 lg:px-4"
              >
                {t("Done")}
              </button>
            </Dialog.Close>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function RemixCharacterStage({
  selectedSourceCount,
  leftCharacters,
  peterCharacters,
  selectedLeftCharacterId,
  selectedPeterCharacterId,
  onSelect,
}: RemixCharacterStageProps) {
  const t = useT();

  return (
    <section className="min-w-0 px-5 py-6 text-[#F3F5F7] [.light_&]:text-[#18212B] sm:px-6 sm:py-7">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="max-w-xl">
          <h2
            tabIndex={-1}
            className="text-lg font-semibold tracking-[-0.02em] outline-none"
          >
            {removeStepNumber(t("3. Choose characters"))}
          </h2>
          <p className="mt-1.5 text-sm leading-6 text-[#8993A1] [.light_&]:text-[#687383]">
            {t(
              "Select one left track and one Peter appearance for this remix batch.",
            )}
          </p>
        </div>
        <div className="shrink-0 self-start text-xs font-medium text-[#9AA3AF] [.light_&]:text-[#687383]">
          {selectedSourceCount === 1
            ? t("1 source selected")
            : t("{n} sources selected", { n: selectedSourceCount })}
        </div>
      </div>

      <div className="mx-auto mt-7 grid w-full max-w-[21rem] grid-cols-2 gap-3 sm:gap-4">
        <CastingSlot
          title={t("Left track")}
          characters={leftCharacters}
          selectedId={selectedLeftCharacterId}
          onSelect={onSelect}
        />
        <CastingSlot
          title={t("Peter appearance")}
          characters={peterCharacters}
          selectedId={selectedPeterCharacterId}
          onSelect={onSelect}
        />
      </div>
    </section>
  );
}
