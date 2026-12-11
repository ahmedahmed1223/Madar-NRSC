import { ListChecks } from 'lucide-react';
import { RbacService } from '../../services/rbacService';
import { assignmentWizardPath, type AssignmentReferenceKind } from '../../services/taskAssignmentReferences';
import { navigateTo } from '../../services/uiEvents';
import type { User } from '../../types';

export function ContextualAssignmentButton({ user, kind, id, proposalId, onNavigate }: {
  user: User;
  kind: AssignmentReferenceKind;
  id: string;
  proposalId?: string;
  onNavigate?: () => void;
}) {
  if (!RbacService.canOpenScreen(user, 'tasks') ||
      !(RbacService.hasPermission(user, 'tasks.create_assign') || RbacService.leadsDepartment(user))) return null;
  return <button type="button" className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-blue-200 bg-white px-3 text-xs font-bold text-blue-800 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-700"
    onClick={() => {
      onNavigate?.();
      navigateTo.emit(assignmentWizardPath(kind, id, proposalId));
    }}>
    <ListChecks size={16} aria-hidden="true" /> {proposalId ? 'فتح المسودة في معالج التكليف' : 'معالج التكليف'}
  </button>;
}
