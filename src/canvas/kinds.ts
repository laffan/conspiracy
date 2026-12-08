// Node kinds: their labels and the colour each is marked with, on the
// canvas (the dot before the kind label) and in the outline.

import type { NodeKind } from "./types";

export const KIND_LABELS: Record<NodeKind, string> = {
  person: "Person", work: "Work", concept: "Concept", theory: "Theory",
  movement: "Movement", event: "Event", institution: "Institution", other: "Other",
};

/** Plural labels for the outline's filter. */
export const KIND_PLURALS: Record<NodeKind, string> = {
  person: "People", work: "Works", concept: "Concepts", theory: "Theories",
  movement: "Movements", event: "Events", institution: "Institutions", other: "Other",
};

export const KIND_COLORS: Record<NodeKind, string> = {
  person: "#d4793b",
  work: "#3e8ed0",
  concept: "#8e6bd8",
  theory: "#c04f8e",
  movement: "#3aa676",
  event: "#c9a227",
  institution: "#6b7c93",
  other: "#9a9a9a",
};

/** Filter order: the kinds people look for most first. */
export const KIND_ORDER: NodeKind[] = ["person", "work", "concept", "theory", "movement", "event", "institution", "other"];
