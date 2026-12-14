import { COLLECTIONS, type ChatMessage } from "../../shared/collections";
import type { AppNotification } from "../../types";
import {
	canonicalMessageChannel,
	chatReadsError,
	compactChatReads,
	conversationChangeError,
	isMessageThreadLink,
	messageError,
	type ChatAttachment,
	type ChatReads,
	type ChatRef,
	type ChatSticker,
	type Conversation,
} from "../../shared/chat";
import { newId } from "../../shared/ids";
import { RbacService } from "../rbacService";
import { apiFetch } from "../http";
import {
	getStored,
	getSnapshot,
	setStored,
	type ApiDomainDeps,
} from "./storeContext";

type ChatDeps = Pick<ApiDomainDeps, "getCurrentUser" | "getUsers"> & {
	markNotificationsReadFor: (matches: (notice: AppNotification) => boolean) => void;
};
export function createChatApi(deps: ChatDeps) {
	// --- INTERNAL CHAT ---
	/** Messages oldest-first (the server stores newest first). */
	function getMessages(): (ChatMessage & { isUrgent?: boolean })[] {
		return [
			...getSnapshot<ChatMessage[]>(COLLECTIONS.messages.storageKey, []),
		].reverse();
	}

	function sendMessage(
		channel: ChatMessage["channel"],
		text: string,
		isUrgent = false,
		extra: { attachments?: ChatAttachment[]; ref?: ChatRef; stickerId?: ChatSticker; replyToMessageId?: string } = {},
	): string {
		const me = deps.getCurrentUser();
		const message = {
			id: newId("msg"),
			channel,
			text: text.trim(),
			isUrgent,
			...(extra.attachments?.length ? { attachments: extra.attachments } : {}),
			...(extra.ref ? { ref: extra.ref } : {}),
			...(extra.stickerId ? { stickerId: extra.stickerId } : {}),
			...(extra.replyToMessageId ? { replyToMessageId: extra.replyToMessageId } : {}),
		};
		const error = messageError(message);
		if (error) throw new Error(error);
		const all = getStored<any[]>(COLLECTIONS.messages.storageKey, []);
		// Shown at once; the server stamps the author, the time and who may read it.
		all.unshift({
			...message,
			userId: me.id,
			userName: me.fullName,
			userAvatar: me.avatarUrl,
			timestamp: new Date().toISOString(),
		});
		// keep the local window bounded; the server keeps the full history
		if (all.length > 3000) all.length = 3000;
		setStored(COLLECTIONS.messages.storageKey, all);
		return message.id;
	}

	/** Older messages of one conversation than this browser holds (oldest first). */
	async function loadOlderMessages(
		channel: string,
		before: string,
		beforeId?: string,
	): Promise<ChatMessage[]> {
		const res = await apiFetch<{ data: ChatMessage[] }>(
			'/api/v1/chat/history?' + new URLSearchParams({ channel, before, ...(beforeId ? { beforeId } : {}) }),
		);
		return res.data;
	}

	// --- GROUP CONVERSATIONS ---
	function getConversations(): Conversation[] {
		const me = deps.getCurrentUser().id;
		return getSnapshot<Conversation[]>(
			COLLECTIONS.conversations.storageKey,
			[],
		).filter((c) => !c.deletedAt && c.memberIds.includes(me));
	}

	/** Creates a group or changes its name and members, checked with the rules the server enforces. */
	function saveConversation(
		data: Pick<Conversation, "name" | "memberIds"> & {
			id?: string;
			adminIds?: string[];
			ownerId?: string;
		},
	): Conversation {
		const me = deps.getCurrentUser();
		const all = getStored<Conversation[]>(
			COLLECTIONS.conversations.storageKey,
			[],
		);
		const idx = data.id ? all.findIndex((c) => c.id === data.id) : -1;
		const before = idx === -1 ? null : all[idx];
		const after: Conversation = {
			...(before || {
				id: newId("cnv"),
				ownerId: me.id,
				ownerName: me.fullName,
				createdAt: new Date().toISOString(),
			}),
			name: data.name.trim(),
			memberIds: data.memberIds,
			adminIds: data.adminIds ?? before?.adminIds ?? [],
			ownerId: data.ownerId ?? before?.ownerId ?? me.id,
		};
		const active = new Set(
			deps
				.getUsers()
				.filter((u) => u.isActive !== false && !u.deletedAt)
				.map((u) => u.id),
		);
		const error = conversationChangeError(
			before,
			after,
			me.id,
			RbacService.hasPermission(me, "messages.groups"),
			active,
		);
		if (error) throw new Error(error);
		if (idx === -1)
			setStored(COLLECTIONS.conversations.storageKey, [after, ...all]);
		else {
			all[idx] = after;
			setStored(COLLECTIONS.conversations.storageKey, all);
		}
		return after;
	}

	function leaveConversation(id: string): void {
		const me = deps.getCurrentUser();
		const group = getConversations().find((c) => c.id === id);
		if (group)
			saveConversation({
				id,
				name: group.name,
				memberIds: group.memberIds.filter((m) => m !== me.id),
				adminIds: (group.adminIds || []).filter((id) => id !== me.id),
			});
	}

	function deleteConversation(id: string): void {
		const all = getStored<Conversation[]>(
			COLLECTIONS.conversations.storageKey,
			[],
		);
		const group = all.find((c) => c.id === id);
		if (!group || group.ownerId !== deps.getCurrentUser().id)
			throw new Error("يحذف المجموعة منشئها");
		setStored(
			COLLECTIONS.conversations.storageKey,
			all.map((c) =>
				c.id === id ? { ...c, deletedAt: new Date().toISOString() } : c,
			),
		);
	}

	/** Where I have read up to in each conversation (shared by my devices). */
	function getChatReads(): ChatReads | undefined {
		const me = deps.getCurrentUser().id;
		return getSnapshot<ChatReads[]>(COLLECTIONS.chatReads.storageKey, []).find(
			(r) => r.id === me,
		);
	}

	function markChannelRead(channel: string, timestamp: string): void {
		const me = deps.getCurrentUser().id;
		const all = getStored<ChatReads[]>(COLLECTIONS.chatReads.storageKey, []);
		const mine = all.find((r) => r.id === me) || {
			id: me,
			userId: me,
			seen: {},
		};
		const seen = compactChatReads(mine.seen);
		if ((seen[channel] || "") >= timestamp) return;
		const next: ChatReads = {
			...mine,
			seen: compactChatReads({ ...seen, [channel]: timestamp }),
		};
		if (chatReadsError(next, me)) return;
		setStored(COLLECTIONS.chatReads.storageKey, [
			next,
			...all.filter((r) => r.id !== me),
		]);
		// Reading the conversation is reading its notification; the next message notifies again.
		const seenIds = new Set(getMessages().filter(message => canonicalMessageChannel(message.channel) === channel &&
			message.timestamp && message.timestamp <= timestamp).map(message => encodeURIComponent(message.id)));
		deps.markNotificationsReadFor(notice => {
			if (!isMessageThreadLink(notice.linkUrl, channel)) return false;
			const id = notice.linkUrl!.split('/entry/')[1];
			return (id && seenIds.has(id)) || notice.createdAt <= timestamp;
		});
	}

	return {
		getMessages,
		sendMessage,
		loadOlderMessages,
		getConversations,
		saveConversation,
		leaveConversation,
		deleteConversation,
		getChatReads,
		markChannelRead,
	};
}
