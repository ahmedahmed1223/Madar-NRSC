import type { CollectionName } from "./collections";

/** Collections read directly by the active route that are not already App selectors. */
export const SCREEN_READER_COLLECTIONS: Readonly<
	Record<string, readonly CollectionName[]>
> = {
	dashboard: [
		"roster",
		"rosterPlans",
		"productionCards",
		"requests",
		"diary",
		"bookings",
		"bulletins",
		"bulletinStories",
	],
	"news-editor": ["newsCorrections", "reviewThreads", "comments"],
	news: ["newsCorrections", "reviewThreads"],
	breaking: ["newsCorrections", "reviewThreads"],
	hr: ["roster", "rosterPlans", "settings", "roles"],
	"work-calendar": [
		"productionCards",
		"requests",
		"diary",
		"bookings",
		"personalTasks",
		"roster",
		"rosterPlans",
	],
	calendar: ["bookings", "resources"],
	messages: ["messages", "conversations", "chatReads", "chatPins"],
	"personal-notes": ["personalNotes"],
	"personal-tasks": ["personalTasks"],
	requests: ["requests", "productionCards"],
	cards: ["productionCards", "workflowTemplates", "requests", "roster", "rosterPlans"],
	workload: [
		"roster",
		"rosterPlans",
		"productionCards",
		"requests",
		"diary",
		"bookings",
		"bulletins",
		"bulletinStories",
	],
	bookings: ["bookings", "resources"],
	diary: ["diary", "bookings", "resources"],
	roster: ["roster", "rosterPlans"],
	announcements: ["announcements", "announcementAcks"],
	bulletins: ["bulletins", "bulletinStories", "bulletinFormats", "onAir"],
	"on-air": ["bulletins", "bulletinStories", "onAir", "offlineAirSessions"],
	"studio-screen": ["onAir", "offlineAirSessions"],
	media: ["mediaFolders"],
	users: ["roles", "settings"],
	settings: ["settings", "roles", "notifications", "notificationPrefs"],
	database: ["settings"],
	tests: ["settings"],
	"notification-settings": ["notificationPrefs"],
	reports: [
		"productionCards",
		"requests",
		"diary",
		"bookings",
		"bulletins",
		"bulletinStories",
	],
	trash: [
		"productionCards",
		"requests",
		"diary",
		"bookings",
		"bulletins",
		"bulletinStories",
		"mediaFolders",
	],
	alerts: ["notifications"],
};

/** Whether a data change needs the active route's legacy direct-read consumers refreshed. */
export function screenNeedsCollectionRefresh(
	screen: string,
	changed: ReadonlySet<CollectionName>,
): boolean {
	return (SCREEN_READER_COLLECTIONS[screen] || []).some((collection) =>
		changed.has(collection),
	);
}
