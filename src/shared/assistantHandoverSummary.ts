import type { CoverageNewsDate } from "./coverageSourceDate";
import type { HandoverReferenceCollection } from "./shiftHandovers";

export type HandoverSummaryDate = CoverageNewsDate & {
	kind: "event" | "published" | "scheduled-publication" | "air" | "due";
};
export type HandoverSummaryReference = {
	collection: HandoverReferenceCollection;
	id: string;
	title: string;
	path: string;
	dates: HandoverSummaryDate[];
	followUp?: "blocked" | "due-missing";
};
