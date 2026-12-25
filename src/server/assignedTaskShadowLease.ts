import { z } from "zod";
import { ENTITY_ID_PATTERN } from "../shared/collections";

const leaseSchema = z
	.object({
		userId: z.string().regex(ENTITY_ID_PATTERN),
		dbId: z.string().regex(ENTITY_ID_PATTERN),
		stationId: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
		expiresAt: z.string(),
		token: z.string().regex(/^[a-f0-9]{64}$/),
	})
	.strict();
export type AssignedTaskShadowLease = Readonly<
	z.infer<typeof leaseSchema> & { expiresAtMs: number }
>;

/** Misconfiguration disables only the experiment, never the canonical service. */
export function parseAssignedTaskShadowLease(
	raw: string | undefined,
	now = Date.now(),
): AssignedTaskShadowLease | undefined {
	if (!raw || raw.length > 2048) return;
	try {
		const lease = leaseSchema.safeParse(JSON.parse(raw));
		if (!lease.success) return;
		const expiresAtMs = Date.parse(lease.data.expiresAt);
		if (
			!Number.isFinite(expiresAtMs) ||
			new Date(expiresAtMs).toISOString() !== lease.data.expiresAt ||
			expiresAtMs <= now ||
			expiresAtMs - now > 30 * 60_000
		)
			return;
		const value = { ...lease.data, expiresAtMs };
		// The lease is internal server state, not serializable diagnostic config.
		Object.defineProperty(value, "token", { enumerable: false });
		Object.defineProperty(value, "toJSON", {
			value: () => undefined,
			enumerable: false,
		});
		return Object.freeze(value);
	} catch {
		/* Invalid lease is OFF. */
	}
}
