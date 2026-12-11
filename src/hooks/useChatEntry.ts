import { useEffect, useState } from 'react';
import type { ChatMessage } from '../shared/chat';
import { apiFetch } from '../services/http';

type Entry = { id: string; messages: ChatMessage[]; error?: string };
const EMPTY: ChatMessage[] = [];

/** Resolve an exact message outside the bootstrap window without scanning intervening pages. */
export function useChatEntry(channel: string, id: string | undefined, alreadyLoaded: boolean) {
  const [entry, setEntry] = useState<Entry>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!id || alreadyLoaded) return;
    const controller = new AbortController();
    const path = '/api/v1/chat/entry/' + encodeURIComponent(id) + '?' + new URLSearchParams({ channel });
    apiFetch<{ data: ChatMessage[] }>(path, { signal: controller.signal, cache: 'no-store' }).then(({ data }) => {
      if (!controller.signal.aborted) setEntry({ id, messages: data });
    }).catch(() => {
      if (!controller.signal.aborted) setEntry({ id, messages: EMPTY, error: 'تعذّر فتح الرسالة. قد تكون خارج نطاق وصولك أو تعذّر الاتصال.' });
    });
    return () => controller.abort();
  }, [channel, id, alreadyLoaded, attempt]);

  const current = id && entry?.id === id ? entry : undefined;
  return {
    messages: alreadyLoaded ? EMPTY : current?.messages ?? EMPTY,
    error: alreadyLoaded ? undefined : current?.error,
    adoptMessage: (message: ChatMessage) => setEntry(value => value && ({ ...value,
      messages: value.messages.map(row => row.id === message.id ? message : row),
    })),
    retry: () => {
      setEntry(undefined);
      setAttempt(value => value + 1);
    },
  };
}
