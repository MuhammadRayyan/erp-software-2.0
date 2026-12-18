"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { Check, SlidersHorizontal } from "lucide-react";
import { useColumnVisibility, type ColumnVisibility } from "@/components/use-column-visibility";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** A card or section the user can show or hide; `hidden` cards start switched off. */
export type CustomizableOption = { id: string; label: string; hidden?: boolean };

type CardVisibility = {
  isCardVisible: (id: string) => boolean;
  isSectionVisible: (id: string) => boolean;
  cards: CustomizableOption[];
  sections: CustomizableOption[];
  toggleCard: (id: string) => void;
  toggleSection: (id: string) => void;
};

const CardVisibilityContext = createContext<CardVisibility | null>(null);

function useCardVisibilityContext() {
  const value = useContext(CardVisibilityContext);
  if (!value) throw new Error("Customizable cards must be rendered inside <CardCustomization>.");
  return value;
}

const defaultsOf = (options: readonly CustomizableOption[]) => Object.fromEntries(options.map((option) => [option.id, !option.hidden]));

/**
 * Holds which summary cards and sections the user has chosen to show on a
 * page (the business overview, a project). Choices persist per user and
 * business (localStorage plus the preferences API) under `cardsKey` and
 * `sectionsKey`, using the same mechanism as table column visibility.
 */
export function CardCustomization({
  businessId,
  cardsKey,
  sectionsKey,
  cards,
  sections = [],
  cardSnapshot,
  sectionSnapshot,
  children,
}: {
  businessId: string;
  cardsKey: string;
  /** Leave out when the page has no sections to hide. */
  sectionsKey?: string;
  cards: CustomizableOption[];
  sections?: CustomizableOption[];
  cardSnapshot?: ColumnVisibility;
  sectionSnapshot?: ColumnVisibility;
  children: ReactNode;
}) {
  const cardDefaults = useMemo(() => defaultsOf(cards), [cards]);
  const sectionDefaults = useMemo(() => defaultsOf(sections), [sections]);
  const cardState = useColumnVisibility(cardsKey, cardDefaults, { businessId, serverSnapshot: cardSnapshot });
  // Hooks run unconditionally; without sections nothing is ever saved under this key.
  const sectionState = useColumnVisibility(sectionsKey ?? `${cardsKey}-sections`, sectionDefaults, { businessId, serverSnapshot: sectionSnapshot });

  const value = useMemo<CardVisibility>(() => ({
    isCardVisible: (id) => cardState.visibility[id] !== false,
    isSectionVisible: (id) => sectionState.visibility[id] !== false,
    cards,
    sections,
    toggleCard: cardState.toggle,
    toggleSection: sectionState.toggle,
  }), [cardState.visibility, cardState.toggle, sectionState.visibility, sectionState.toggle, cards, sections]);

  return <CardVisibilityContext.Provider value={value}>{children}</CardVisibilityContext.Provider>;
}

/** "Customize" menu listing every card and section with a checkmark toggle. */
export function CardCustomizeMenu() {
  const { cards, sections, isCardVisible, isSectionVisible, toggleCard, toggleSection } = useCardVisibilityContext();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" size="sm" className="gap-1.5">
          <SlidersHorizontal className="size-3.5" /> Customize
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {cards.length > 0 ? <DropdownMenuLabel>Summary cards</DropdownMenuLabel> : null}
        {cards.map((card) => (
          <ToggleItem key={card.id} label={card.label} checked={isCardVisible(card.id)} onToggle={() => toggleCard(card.id)} />
        ))}
        {cards.length > 0 && sections.length > 0 ? <DropdownMenuSeparator /> : null}
        {sections.length > 0 ? <DropdownMenuLabel>Sections</DropdownMenuLabel> : null}
        {sections.map((section) => (
          <ToggleItem key={section.id} label={section.label} checked={isSectionVisible(section.id)} onToggle={() => toggleSection(section.id)} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ToggleItem({ label, checked, onToggle }: { label: string; checked: boolean; onToggle: () => void }) {
  return (
    <DropdownMenuItem
      role="menuitemcheckbox"
      aria-checked={checked}
      aria-label={label}
      onSelect={(event) => {
        event.preventDefault();
        onToggle();
      }}
    >
      <span className="grid w-4 place-items-center">{checked ? <Check className="size-3.5" /> : null}</span>
      {label}
    </DropdownMenuItem>
  );
}

/** Renders its children only while the section is switched on. */
export function CustomizableSection({ id, className, children }: { id: string; className?: string; children: ReactNode }) {
  const { isSectionVisible } = useCardVisibilityContext();
  if (!isSectionVisible(id)) return null;
  return className ? <div className={className}>{children}</div> : <>{children}</>;
}

/** Renders its children only while at least one of the cards or sections is
 *  shown (e.g. the period picker, which only the period-based ones use). */
export function CardGate({ ids, sectionIds = [], children }: { ids: readonly string[]; sectionIds?: readonly string[]; children: ReactNode }) {
  const { cards, sections, isCardVisible, isSectionVisible } = useCardVisibilityContext();
  const presentCards = new Set(cards.map((card) => card.id));
  const presentSections = new Set(sections.map((section) => section.id));
  const anyShown = ids.some((id) => presentCards.has(id) && isCardVisible(id))
    || sectionIds.some((id) => presentSections.has(id) && isSectionVisible(id));
  if (!anyShown) return null;
  return <>{children}</>;
}

/** Card visibility for a card grid. */
export function useCardVisibility() {
  const { isCardVisible } = useCardVisibilityContext();
  return isCardVisible;
}
