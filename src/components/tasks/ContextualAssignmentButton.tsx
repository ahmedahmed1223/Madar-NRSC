import { ListChecks } from 'lucide-react';
import { RbacService } from '../../services/rbacService';
import { assignmentWizardPath, type AssignmentReferenceKind } from '../../services/taskAssignmentReferences';
import { navigateTo } from '../../services/uiEvents';
import type { User } from '../../types';

export function ContextualAssignmentButton({ user, kind, id, onNavigate }: {
  user: User;
  kind: AssignmentReferenceKind;
  id: string;
  onNavigate?: () => void;
}) {
  if (!RbacService.canOpenScreen(user, 'tasks') ||
      !(RbacService.hasPermission(user, 'tasks.create_assign') || RbacService.leadsDepartment(user))) return null;
  return <button type="button" className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-blue-200 bg-white px-3 text-xs font-bold text-blue-800 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-700"
    onClick={() => {
      onNavigate?.();
      navigateTo.emit(assignmentWizardPath(kind, id));
    }}>
    <ListChecks size={16} aria-hidden="true" /> معالج التكليف
  </button>;
}
