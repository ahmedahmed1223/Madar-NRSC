import { handoverDate } from "./shiftHandovers";

/** Represent real source instants only; never invent a time for a date-only or local timestamp. */
export function assistantSourceInstant(value: unknown): string | undefined {
	if (
		typeof value !== "string" ||
		!handoverDate(value.slice(0, 10)) ||
		!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
			value,
		)
	)
		return;
	const ms = Date.parse(value);
	if (Number.isFinite(ms)) return new Date(ms).toISOString();
}

export function assistantSourceDate<K extends string>(
	key: K,
	value: unknown,
): Partial<Record<K, string>> {
	const iso = assistantSourceInstant(value);
	return iso ? ({ [key]: iso } as Record<K, string>) : {};
}
