import React from "react";
import type { AnnouncementRecord } from "../../shared/announcements";
import { sanitizeHtml } from "../../utils/sanitizeHtml";

export function AnnouncementBody({
	announcement,
	className = "",
}: {
	announcement: Pick<AnnouncementRecord, "body" | "bodyHtml">;
	className?: string;
}) {
	if (announcement.bodyHtml?.trim()) {
		return (
			<div
				className={`rich-content break-words [overflow-wrap:anywhere] [&_img]:h-auto [&_img]:max-w-full [&_video]:h-auto [&_video]:max-w-full ${className}`}
				dangerouslySetInnerHTML={{
					__html: sanitizeHtml(announcement.bodyHtml),
				}}
			/>
		);
	}
	return (
		<div
			className={`whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${className}`}
		>
			{announcement.body}
		</div>
	);
}
