import React from 'react';
import { ChevronLeft, Home, ArrowRight } from 'lucide-react';
import { Badge } from '../common/Badge';

export interface BreadcrumbItem {
  label: string;
  onClick?: () => void;
  icon?: React.ReactNode;
}

interface BreadcrumbsProps {
  items: BreadcrumbItem[];
  statusBadge?: {
    label: string;
    variant: 'default' | 'primary' | 'success' | 'warning' | 'danger';
  };
  onBack?: () => void;
  backLabel?: string;
  actions?: React.ReactNode;
}

export function WorkspaceBack({ onBack, label = 'رجوع' }: { onBack: () => void; label?: string }) {
  return <button type="button" onClick={onBack}
    className="workspace-navigation-action inline-flex min-h-11 items-center gap-1.5 px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-700 text-xs font-semibold rounded-lg transition-colors cursor-pointer border border-slate-300"
    title={label === 'رجوع' ? 'العودة إلى الشاشة السابقة' : label}>
    <ArrowRight className="size-4 shrink-0" aria-hidden="true" />
    <span>{label}</span>
  </button>;
}

export const Breadcrumbs: React.FC<BreadcrumbsProps> = ({
  items,
  statusBadge,
  onBack,
  backLabel = 'رجوع',
  actions,
}) => {
  return (
    <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-1.5 sm:gap-3 border-b border-slate-200 pb-2 mb-3">
      {/* Navigation Breadcrumb Trail */}
      <div className="flex items-center flex-wrap gap-2 min-w-0 max-w-full text-xs">
        {onBack && <WorkspaceBack onBack={onBack} label={backLabel} />}

        <nav aria-label="مسار الصفحة" className="min-w-0 max-w-full">
          <ol className="flex items-center flex-wrap gap-1.5 min-w-0 max-w-full text-slate-500">
            <li className="inline-flex items-center"><Home className="w-3.5 h-3.5 shrink-0 text-slate-500" aria-hidden="true" /></li>
            {items.map((item, index) => {
              const isLast = index === items.length - 1;
              return (
                <li key={index} className="inline-flex items-center gap-1.5 min-w-0">
                  <ChevronLeft className="w-3.5 h-3.5 shrink-0 text-slate-300" aria-hidden="true" />
                  {isLast ? (
                    <span aria-current="page" className="font-bold text-slate-900 min-w-0 max-w-[200px] sm:max-w-xs flex items-center gap-1">
                      {item.icon}
                      <span className="truncate" title={item.label}>{item.label}</span>
                    </span>
                  ) : item.onClick ? (
                    <button
                      type="button"
                      onClick={item.onClick}
                      className="workspace-navigation-action min-h-11 px-2 rounded-lg hover:text-blue-600 hover:bg-slate-100 transition-colors font-medium cursor-pointer flex items-center gap-1"
                    >
                      {item.icon}
                      {item.label}
                    </button>
                  ) : (
                    <span className="font-medium flex items-center gap-1">
                      {item.icon}
                      {item.label}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </nav>

        {statusBadge && (
          <Badge variant={statusBadge.variant} className="ms-1">
            {statusBadge.label}
          </Badge>
        )}
      </div>

      {/* Optional action buttons on the left (RTL) */}
      {actions && <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full self-end sm:self-auto">{actions}</div>}
    </div>
  );
};
