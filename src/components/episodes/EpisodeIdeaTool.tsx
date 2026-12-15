import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Lightbulb } from 'lucide-react';
import { authClient } from '../../services/authClient';
import { dataStore } from '../../services/dataStore';
import { RbacService } from '../../services/rbacService';
import { AiNewsCoPilotModal } from '../editor/AiNewsCoPilotModal';
import { FieldTool } from '../editor/FieldTool';

function currentScope() {
  const actor = authClient.getSession()?.user;
  if (!actor || !RbacService.canOpenScreen(actor, 'programmes-preparation') ||
      !['episodes.edit', 'episodes.create'].some(permission => RbacService.hasPermission(actor, permission))) return null;
  return dataStore.workspaceEntryScope(actor.id);
}

/** Only the visible topic goes into the editable prompt. Keep notes and research private. */
export function EpisodeIdeaTool({ label, topic, value, onChange, singleLine }: {
  label: string; topic: string; value: string; onChange: (text: string) => void; singleLine?: boolean;
}) {
  const [draft, setDraft] = useState<{ scope: string; topic: string; value: string }>();
  const scope = currentScope();
  if (!scope) return null;
  const current = draft?.scope === scope && draft.value === value && draft.topic === topic;
  return <>
    <FieldTool label={label} icon={Lightbulb} onClick={() => setDraft({ scope, topic, value })} />
    {current && createPortal(<AiNewsCoPilotModal isOpen planningOnly workspace="programmes" initialMode="IDEAS"
      currentTitle={topic} onClose={() => setDraft(undefined)}
      onUseIdea={text => {
        const idea = singleLine ? text.replace(/\s+/g, ' ').trim() : text.trim();
        if (!idea || currentScope() !== scope || value.trim() === idea) return;
        onChange(value.trim() ? value + (singleLine ? ' — ' : '\n') + idea : idea);
      }} />, document.body)}
  </>;
}
