import React, { useState } from 'react';
import { Clock, ExternalLink, PanelLeftOpen } from 'lucide-react';
import { Badge } from '../common/Badge';
import { apiService } from '../../services/api';
import { canOpenWorkTarget } from '../../services/taskBoard';
import { buildUnifiedWorkItems, type UnifiedWorkSource } from '../../services/unifiedWorkInbox';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { canClaimStep, stepTypesOf } from '../../shared/productionCards';
import type { EditorialTask, SystemSettings, User } from '../../types';

export interface UnifiedEnabledModules {
  tasks: boolean;
  assignments: boolean;
  requests: boolean;
  personalTasks: boolean;
}

interface UnifiedWorkInboxViewProps {
  currentUser: User;
  actorDeptId?: string;
  now: number;
  settings: SystemSettings;
  enabledModules: UnifiedEnabledModules;
  assignedOnly: boolean;
  tasks: EditorialTask[];
  searchQuery: string;
  onSelectTask: (taskId: string) => void;
  onOpenLink?: (path: string) => void;
}

export const UnifiedWorkInboxView: React.FC<UnifiedWorkInboxViewProps> = ({
  currentUser,
  actorDeptId,
  now,
  settings,
  enabledModules,
  assignedOnly,
  tasks,
  searchQuery,
  onSelectTask,
  onOpenLink,
}) => {
  const [unifiedSourceFilter, setUnifiedSourceFilter] = useState<'ALL' | UnifiedWorkSource>('ALL');

  const safeCardActor = () => {
    try {
      return apiService.cardActor(undefined, true);
    } catch {
      return null;
    }
  };
  const cardActor = enabledModules.assignments ? safeCardActor() : null;
  const unifiedItems = buildUnifiedWorkItems({
    userId: currentUser.id,
    departmentId: actorDeptId,
    now,
    enabledModules,
    assignedOnly,
    tasks,
    cards: enabledModules.assignments ? apiService.getCards() : [],
    stepTypes: stepTypesOf(settings),
    canClaimStepFn: cardActor ? (step) => canClaimStep(step, cardActor) : undefined,
    requests: enabledModules.requests ? apiService.getRequests() : [],
    personalTasks: enabledModules.personalTasks ? apiService.getPersonalTasks() : [],
    searchQuery,
  });
  const visibleUnifiedItems = unifiedSourceFilter === 'ALL'
    ? unifiedItems
    : unifiedItems.filter((item) => item.source === unifiedSourceFilter);

  return (
    <div role="region" aria-label="صندوق العمل الموحّد" className="space-y-4">
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setUnifiedSourceFilter('ALL')}
          className={`min-h-9 px-3 rounded-xl text-xs font-bold border transition-colors ${
            unifiedSourceFilter === 'ALL' ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
          }`}
        >
          الكل ({unifiedItems.length})
        </button>
        {enabledModules.tasks && (
          <button
            type="button"
            onClick={() => setUnifiedSourceFilter('TASK')}
            className={`min-h-9 px-3 rounded-xl text-xs font-bold border transition-colors ${
              unifiedSourceFilter === 'TASK' ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            المهام ({unifiedItems.filter((i) => i.source === 'TASK').length})
          </button>
        )}
        {enabledModules.assignments && (
          <button
            type="button"
            onClick={() => setUnifiedSourceFilter('CARD_STEP')}
            className={`min-h-9 px-3 rounded-xl text-xs font-bold border transition-colors ${
              unifiedSourceFilter === 'CARD_STEP' ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            خطوات التكليفات ({unifiedItems.filter((i) => i.source === 'CARD_STEP').length})
          </button>
        )}
        {enabledModules.requests && (
          <button
            type="button"
            onClick={() => setUnifiedSourceFilter('REQUEST')}
            className={`min-h-9 px-3 rounded-xl text-xs font-bold border transition-colors ${
              unifiedSourceFilter === 'REQUEST' ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            طلبات الأقسام ({unifiedItems.filter((i) => i.source === 'REQUEST').length})
          </button>
        )}
        {enabledModules.personalTasks && (
          <button
            type="button"
            onClick={() => setUnifiedSourceFilter('PERSONAL_TASK')}
            className={`min-h-9 px-3 rounded-xl text-xs font-bold border transition-colors ${
              unifiedSourceFilter === 'PERSONAL_TASK' ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            المهام الشخصية ({unifiedItems.filter((i) => i.source === 'PERSONAL_TASK').length})
          </button>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
        {visibleUnifiedItems.length === 0 ? (
          <p className="py-12 px-4 text-center text-xs text-slate-500">
            لا توجد عناصر مفتوحة في صندوق عملك الموحّد حالياً.
          </p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {visibleUnifiedItems.map((item) => {
              const canOpen = item.source === 'TASK' ? true : !!onOpenLink && canOpenWorkTarget(currentUser, item.path);
              return (
                <li key={item.key} className="p-3.5 hover:bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-2xs font-bold">
                        {item.sourceLabel}
                      </span>
                      {item.urgent && <Badge variant="danger" size="sm">عاجل</Badge>}
                      {item.blocked && <Badge variant="danger" size="sm">متوقفة</Badge>}
                      {item.overdue && (
                        <span className="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 text-2xs font-bold">
                          متأخرة
                        </span>
                      )}
                      <span className="text-2xs text-slate-500 font-semibold">{item.statusLabel}</span>
                    </div>
                    <button
                      type="button"
                      disabled={!canOpen}
                      onClick={() => {
                        if (item.source === 'TASK' && item.taskId) onSelectTask(item.taskId);
                        else if (canOpen) onOpenLink?.(item.path);
                      }}
                      className="text-right text-xs font-bold text-slate-900 hover:text-blue-700 hover:underline disabled:no-underline disabled:text-slate-700 block"
                    >
                      {item.title}
                    </button>
                    {item.subtitle && <p className="text-2xs text-slate-500 line-clamp-1">{item.subtitle}</p>}
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {item.dueAt && Number.isFinite(Date.parse(item.dueAt)) && (
                      <span className={`inline-flex items-center gap-1 text-2xs tabular-nums ${item.overdue ? 'text-amber-800 font-bold' : 'text-slate-500'}`}>
                        <Clock className="w-3 h-3" aria-hidden="true" />
                        {new Date(item.dueAt).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' })}
                      </span>
                    )}
                    {canOpen && (
                      <button
                        type="button"
                        onClick={() => {
                          if (item.source === 'TASK' && item.taskId) onSelectTask(item.taskId);
                          else onOpenLink?.(item.path);
                        }}
                        className="min-h-10 px-3 inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 text-xs font-bold text-slate-700"
                      >
                        {item.source === 'TASK' ? <PanelLeftOpen className="w-3.5 h-3.5" aria-hidden="true" /> : <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />}
                        فتح
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
};
