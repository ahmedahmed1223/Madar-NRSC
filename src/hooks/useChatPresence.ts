import { useEffect, useState } from 'react';
import { useLiveData } from './useLiveData';
import { useOnlineStatus } from './useOnlineStatus';
import { apiService } from '../services/api';
import { apiFetch } from '../services/http';
import { CHAT_PRESENCE_HEARTBEAT_MS, CHAT_PRESENCE_LIMIT, CHAT_PRESENCE_POLL_MS, type ChatPresence } from '../shared/chatPresence';

export function useChatPresenceHeartbeat(userId: string | undefined, allowed: boolean) {
  useLiveData(['workspacePrefs']);
  const sharesPresence = apiService.getWorkspaceChatInbox()?.sharePresence !== false;
  const { isOnline } = useOnlineStatus();
  useEffect(() => {
    if (!userId || !allowed || !sharesPresence || !isOnline) return;
    let disposed = false;
    let lastRequest = 0;
    let controller: AbortController | undefined;
    const send = () => {
      if (disposed || document.visibilityState !== 'visible' || Date.now() - lastRequest < CHAT_PRESENCE_HEARTBEAT_MS / 2) return;
      lastRequest = Date.now();
      if (controller) return;
      controller = new AbortController();
      void apiFetch('/api/v1/chat/presence/heartbeat', {
        method: 'POST', json: {}, signal: controller.signal,
      }).catch(() => {}).finally(() => { controller = undefined; });
    };
    const initial = window.setTimeout(send, 250);
    const timer = window.setInterval(send, CHAT_PRESENCE_HEARTBEAT_MS);
    document.addEventListener('visibilitychange', send);
    return () => {
      disposed = true;
      // Prevent a late 401/403 from a prior account from affecting the next session.
      controller?.abort();
      window.clearTimeout(initial);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', send);
    };
  }, [userId, allowed, sharesPresence, isOnline]);
}

export function usePeerChatPresence(userIds: readonly string[]) {
  const { isOnline } = useOnlineStatus();
  const key = [...new Set(userIds)].slice(0, CHAT_PRESENCE_LIMIT).sort().join(',');
  const [status, setStatus] = useState<{ key: string; peers: Record<string, ChatPresence> }>();
  useEffect(() => {
    if (!key || !isOnline) {
      setStatus(undefined);
      return;
    }
    let stopped = false;
    let controller: AbortController | undefined;
    const update = async () => {
      if (document.visibilityState !== 'visible' || controller) return;
      controller = new AbortController();
      try {
        const peers = await apiFetch<Record<string, ChatPresence>>('/api/v1/chat/presence?users=' + encodeURIComponent(key), {
          signal: controller.signal, cache: 'no-store',
        });
        if (!stopped) setStatus({ key, peers });
      } catch {
        if (!stopped) setStatus(undefined);
      } finally {
        controller = undefined;
      }
    };
    void update();
    const timer = window.setInterval(update, CHAT_PRESENCE_POLL_MS);
    document.addEventListener('visibilitychange', update);
    return () => {
      stopped = true;
      controller?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [key, isOnline]);
  return isOnline && status?.key === key ? status.peers : {};
}
