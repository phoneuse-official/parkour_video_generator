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

  return (
    <>
      <span className="relative block">
        {character ? (
          <RemixCharacterPortrait
            key={character.id}
            character={character}
            sizes="(max-width: 640px) 40vw, 10rem"
          />
        ) : (
          <span className="flex aspect-[3/4] w-full items-center justify-center rounded-[10px] bg-[#191e26] text-[#697180] [.light_&]:bg-[#f0f2f5] [.light_&]:text-[#9aa1ad]">
            <UserRound className="h-7 w-7" aria-hidden="true" />
          </span>
        )}
        {character ? (
          <span className="absolute right-2.5 top-2.5 grid h-6 w-6 place-items-center rounded-full border border-[#8E9AFF] bg-[#6375F5] text-white shadow-[0_4px_14px_rgba(75,68,170,0.28)] [.light_&]:border-[#4B5FDD] [.light_&]:bg-[#4B5FDD]">
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
        ) : null}
      </span>
      <span className="mt-3 flex min-w-0 items-start gap-2 px-0.5 pb-0.5 text-left">
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-semibold leading-4 text-[#9AA3AF] [.light_&]:text-[#687383]">
            {title}
          </span>
          <span className="mt-0.5 block truncate text-sm font-semibold leading-5 text-[#f3f4f7] [.light_&]:text-[#171a21]">
            {character?.label ?? title}
          </span>
          <span className="mt-1 block text-xs leading-4 text-[#7F8997] [.light_&]:text-[#667085]">
            {optionCount === 1
              ? t("1 option")
              : t("{n} options", { n: optionCount })}
          </span>
        </span>
        {editable ? (
          <ChevronRight
            className="mt-3 h-4 w-4 shrink-0 text-[#8E9AFF] transition-transform group-hover:translate-x-0.5 motion-reduce:transform-none [.light_&]:text-[#4B5FDD]"
            aria-hidden="true"
          />
        ) : null}
      </span>
    </>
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
    "group block w-full min-w-0 rounded-[14px] border p-2.5",
    selectedCharacter
      ? "border-[#303642] bg-[#151920] [.light_&]:border-[#dce1e8] [.light_&]:bg-white"
      : "border-dashed border-[#353c47] bg-[#13171d] [.light_&]:border-[#cfd5de] [.light_&]:bg-[#f8f9fb]",
  );

  if (!editable) {
    return (
      <div className={slotClassName}>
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
          type="button"
          className={cn(
            slotClassName,
            "cursor-pointer text-left transition duration-150 hover:-translate-y-0.5 hover:border-[#6375F5]/70 hover:bg-[#171D26] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6375F5] focus-visible:ring-offset-2 focus-visible:ring-offset-[#11161D] motion-reduce:transform-none motion-reduce:transition-none [.light_&]:hover:border-[#4B5FDD]/60 [.light_&]:hover:bg-[#F7F8FA] [.light_&]:focus-visible:ring-[#4B5FDD] [.light_&]:focus-visible:ring-offset-white",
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
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[#05070A]/76 backdrop-blur-sm data-[state=closed]:animate-out data-[state=open]:animate-in motion-reduce:animate-none motion-reduce:backdrop-blur-none" />
        <Dialog.Content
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
          className="fixed inset-x-0 bottom-0 z-50 grid max-h-[calc(100dvh-0.75rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden rounded-t-[22px] border border-white/[0.08] bg-[#11161D] px-4 pt-4 text-[#F3F5F7] shadow-[0_-20px_60px_rgba(0,0,0,0.45)] outline-none [.light_&]:border-[#DDE3EA] [.light_&]:bg-white [.light_&]:text-[#18212B] [.light_&]:shadow-[0_-18px_50px_rgba(28,39,52,0.14)] sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:w-[min(92vw,42rem)] sm:max-h-[88dvh] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-[18px] sm:p-5"
        >
          <div className="mb-5">
            <div className="min-w-0">
              <Dialog.Title className="text-base font-semibold tracking-[-0.01em]">
                {removeStepNumber(t("3. Choose characters"))}
              </Dialog.Title>
              <Dialog.Description className="mt-1 max-w-lg text-sm leading-5 text-[#8993A1] [.light_&]:text-[#687383]">
                {t(
                  "Select one left track and one Peter appearance for this remix batch.",
                )}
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
          <div className="flex justify-end border-t border-white/[0.07] bg-[#11161D] py-4 [.light_&]:border-[#DDE3EA] [.light_&]:bg-white sm:mt-5 sm:pb-0">
            <Dialog.Close asChild>
              <button
                type="button"
                className="inline-flex h-11 items-center justify-center rounded-[10px] bg-[#6375F5] px-5 text-sm font-semibold text-white transition hover:bg-[#7383F7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#6375F5] focus-visible:ring-offset-2 focus-visible:ring-offset-[#11161D] motion-reduce:transition-none [.light_&]:bg-[#4B5FDD] [.light_&]:focus-visible:ring-[#4B5FDD] [.light_&]:focus-visible:ring-offset-white sm:h-9 sm:px-4"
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

      <div className="mx-auto mt-7 grid w-full max-w-[22rem] grid-cols-2 gap-3.5 sm:gap-4">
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
