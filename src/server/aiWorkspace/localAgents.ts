import { aiWorkspaceAgentProfiles, type AiWorkspaceAgentId, type AiWorkspaceAgentProfile } from '../../shared/aiWorkspaceAgents';
import type { AuthContext } from '../auth';

type Domain = 'news' | 'programmes' | 'general';

/** Specialist prompts do not grant document access or the ability to write an editorial record. */
export function permittedWorkspaceAgents(actor: AuthContext, requestedDomain?: Domain) {
  const news = actor.moduleAllowed?.('editorialAi') && actor.can('news.view');
  const programmes = actor.moduleAllowed?.('programmeAi') && (actor.can('programs.view') || actor.can('episodes.view'));
  const media = actor.moduleAllowed?.('media') && actor.can('media.view');
  const reports = actor.moduleAllowed?.('reports') && (actor.can('reports.export') || actor.can('workLog.manage'));
  const domains: Domain[] = requestedDomain ? [requestedDomain] : ['news', 'programmes', 'general'];

  return aiWorkspaceAgentProfiles.filter((profile: AiWorkspaceAgentProfile) => {
    const scopeMatches = profile.domains.some(domain => domains.includes(domain) &&
      (domain === 'news' ? news : domain === 'programmes' ? programmes : true));
    if (!scopeMatches) return false;
    switch (profile.id) {
      case 'researcher': return Boolean(news || programmes);
      case 'archivist': return Boolean(media);
      case 'planner': return Boolean(news || programmes);
      case 'editor': return Boolean(news && (actor.can('news.edit_own') || actor.can('news.edit_any') || actor.can('news.create')));
      case 'reviewer': return Boolean(news && (actor.can('news.review') || actor.can('news.approve')) || programmes && actor.can('episodes.edit'));
      case 'producer': return Boolean(programmes && (actor.can('episodes.edit') || actor.can('programs.manage')));
      case 'supervisor-reports': return Boolean(reports);
    }
  });
}

export function workspaceAgentFor(actor: AuthContext, agentId: AiWorkspaceAgentId, domain?: Domain) {
  return permittedWorkspaceAgents(actor, domain).find(profile => profile.id === agentId);
}
