import { assistantSourceDate } from "../shared/assistantSourceTime";
import { episodeGuestList, guestKey } from "../shared/episodePlan";
import { tokenize } from "../shared/arabicSearch";
import { ENTITY_ID_PATTERN } from "../shared/collections";
import type { Episode, Guest } from "../types";
import type { AuthContext } from "./auth";
import type { NewsroomDatabase } from "./db";
import { episodeProgrammeAiAccess } from "./episodeResearch";
import { canRead } from "./policy";
import type { SyncService } from "./sync";

const intent = "episode-plan" as const;
const MAX_TEXT = 1_200;
const bounded = (value: unknown, max = MAX_TEXT) =>
	typeof value === "string" ? value.trim().slice(0, max) : "";
const unavailable = { kind: "unavailable" as const, intent };

function terms(value: unknown) {
	return [...new Set(tokenize(value).filter((word) => word.length >= 3))].slice(0, 12);
}

/** Read-only facts from the saved episode plan and only guests already linked to that plan. */
export function answerAssistantEpisodePlan(
	db: NewsroomDatabase,
	sync: Pick<SyncService, "collectionContext">,
	auth: AuthContext,
	episodeId: unknown,
) {
	if (episodeId === undefined) return { kind: "context-required" as const, intent };
	if (typeof episodeId !== "string" || episodeId.length > 128) return unavailable;
	const context = sync.collectionContext(auth, "episodes", episodeId);
	const episode = context?.parent.d as Episode | undefined;
	if (
		!context || context.parent.deleted || !episode || episode.id !== episodeId ||
		episode.deletedAt || !episode.programId
	) return unavailable;
	// Reuse canonical preparation-screen, episode/program, station-binding, and
	// programme-AI checks. Conflicting station declarations fail closed there.
	const access = episodeProgrammeAiAccess(db, auth, episodeId);
	const program = access?.program?.d;
	const stationId = access?.station;
	if (!access || !program || !stationId || access.episode.id !== context.parent.id ||
		program.id !== episode.programId || program.deletedAt) return unavailable;

	const linked = episodeGuestList(episode)
		.filter((guest) => guest && typeof guestKey(guest) === "string")
		.slice(0, 60);
	const linkedIds = [...new Set(linked.map((guest) => guestKey(guest)).filter((id): id is string =>
		typeof id === "string" && id !== "." && id !== ".." && id.length <= 128 && ENTITY_ID_PATTERN.test(id),
	))];
	const guestProfiles = new Map<string, Pick<Guest, "id" | "fullName" | "organization" | "jobTitle" | "specialty">>();
	if (auth.can("guests.view") || auth.can("guests.manage")) {
		for (const id of linkedIds) {
			const row = db.getRow("guests", id);
			const profile = row?.d as Guest | undefined;
			if (!row || row.deleted || !profile || profile.deletedAt || profile.id !== id ||
				!canRead(auth, "guests", profile, (collection, key) => db.getRow(collection, key)?.d)) continue;
			// The assistant gets only the public directory profile, never contact data,
			// internal notes, or appearance history. It does not search the global directory.
			guestProfiles.set(id, {
				id,
				fullName: bounded(profile.fullName, 160),
				organization: bounded(profile.organization, 240),
				jobTitle: bounded(profile.jobTitle, 180),
				specialty: bounded(profile.specialty, 240),
			});
		}
	}

	const topics = (Array.isArray(episode.topics) ? episode.topics : [])
		.slice(0, 30)
		.flatMap((topic) => typeof topic?.title === "string" && topic.title.trim() ? [{
			id: bounded(topic.id, 128),
			title: bounded(topic.title, 240),
			angle: bounded(topic.angle, 500),
			notes: bounded(topic.notes),
			targetSeconds: Number.isFinite(topic.targetSeconds) && topic.targetSeconds! >= 0 ? topic.targetSeconds : undefined,
		}] : []);
	const questions = (Array.isArray(episode.questions) ? episode.questions : [])
		.slice(0, 80)
		.flatMap((question) => {
			if (typeof question?.questionText !== "string" || !question.questionText.trim()) return [];
			if (question.guestId && !guestProfiles.has(question.guestId)) return [];
			return [{
				id: bounded(question.id, 128),
				text: bounded(question.questionText, 1_000),
				topic: bounded(question.topicName, 240),
				kind: bounded(question.kind, 40),
				asked: question.isAsked === true,
			}];
		});
	const guestSuggestions = topics.flatMap((topic) => {
		const topicTerms = terms(`${topic.title} ${topic.angle}`);
		if (!topicTerms.length) return [];
		const matches = linkedIds.flatMap((id) => {
			const profile = guestProfiles.get(id);
			if (!profile) return [];
			const profileText = `${profile.jobTitle} ${profile.organization} ${profile.specialty}`;
			const matchedTerms = topicTerms.filter((word) => tokenize(profileText).includes(word));
			if (!matchedTerms.length) return [];
			return [{ guest: profile, matchedTerms }];
		}).slice(0, 3);
		return matches.map(({ guest, matchedTerms }) => ({
			topicId: topic.id,
			topicTitle: topic.title,
			guestId: guest.id,
			guestName: guest.fullName,
			jobTitle: guest.jobTitle,
			organization: guest.organization,
			specialty: guest.specialty,
			matchedTerms,
		}));
	});

	return {
		kind: intent,
		source: {
			id: episode.id,
			path: `/episodes/${encodeURIComponent(episode.id)}`,
			title: bounded(episode.title, 240) || "الحلقة المحددة",
			programTitle: bounded(program.name, 240) || bounded(episode.programName, 240),
			stationId,
			revision: context.parent.v,
			...assistantSourceDate("updatedAt", episode.updatedAt),
		},
		brief: {
			idea: bounded(episode.brief?.idea),
			angle: bounded(episode.brief?.angle),
			message: bounded(episode.brief?.message),
			audience: bounded(episode.brief?.audience, 500),
			sources: bounded(episode.brief?.sources),
		},
		topics,
		questions,
		guests: [...guestProfiles.values()].map((guest) => ({
			id: guest.id,
			name: guest.fullName,
			jobTitle: guest.jobTitle,
			organization: guest.organization,
			specialty: guest.specialty,
		})),
		guestKnowledgeAvailable: auth.can("guests.view") || auth.can("guests.manage"),
		guestSuggestions,
		limitation: "معاينة محلية من النسخة المحفوظة للحلقة. اقتراح الضيف يقتصر على الملفات المرتبطة بهذه الخطة ويطابق كلمات المحور مع الملف؛ لا يضيف ضيفًا ولا يغير الخطة أو يعتمدها.",
	};
}
