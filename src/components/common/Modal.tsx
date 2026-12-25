import React, { useId, useRef } from 'react';
import { X } from 'lucide-react';
import { DialogText } from './DialogText';
import { useModalFocus } from '../../hooks/useModalFocus';
import { tabStops } from '../../shared/focus';

interface ModalProps {
  mobileSheet?: boolean;
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  children: React.ReactNode;
  maxWidth?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '4xl' | '6xl';
  size?: 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '4xl' | '6xl' | string;
}

export const Modal: React.FC<ModalProps> = ({
  mobileSheet,
  isOpen,
  onClose,
  title,
  subtitle,
  initialFocusRef,
  children,
  maxWidth = '2xl',
  size,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const subtitleId = useId();
  useModalFocus(isOpen, dialogRef, {
    close: onClose,
    initialFocus: () => {
      const fields = contentRef.current ? tabStops(contentRef.current) : [];
      return initialFocusRef?.current || fields.find(element => element.matches('input, select, textarea, [data-autofocus]'));
    },
  });

  if (!isOpen) return null;

  const maxWidthClasses = {
    sm: 'max-w-sm',
    md: 'max-w-md',
    lg: 'max-w-lg',
    xl: 'max-w-xl',
    '2xl': 'max-w-2xl',
    '4xl': 'max-w-4xl',
    '6xl': 'max-w-6xl',
  };

  const effectiveWidthKey = (size || maxWidth) as keyof typeof maxWidthClasses;
  const widthClass = maxWidthClasses[effectiveWidthKey] || maxWidthClasses['2xl'];

  return (
    <div className={`fixed inset-0 z-50 flex justify-center sm:p-4 bg-slate-900/60 backdrop-blur-xs ${mobileSheet ? 'items-end sm:items-center' : 'items-center p-2'}`}>
      <div
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
        aria-labelledby={titleId}
        aria-describedby={subtitle ? subtitleId : undefined}
        aria-modal="true"
        className={`workspace-dialog relative w-full ${widthClass} flex flex-col bg-white rounded-2xl shadow-2xl overflow-hidden max-h-[calc(100dvh-2rem)] ${mobileSheet ? 'max-sm:rounded-b-none max-sm:pb-[env(safe-area-inset-bottom)]' : ''}`}
      >
        {/* Header */}
        <div className="midone-dialog-heading flex shrink-0 items-center justify-between gap-3 px-4 sm:px-6 py-2 sm:py-3 border-b border-slate-200 bg-slate-50/80">
          <DialogText titleId={titleId} className="max-h-[35dvh]">
            <h3 id={titleId} className="text-base sm:text-lg font-bold text-slate-900">{title}</h3>
            {subtitle && <p id={subtitleId} className="text-xs leading-relaxed text-slate-600 mt-0.5">{subtitle}</p>}
          </DialogText>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="shrink-0 min-w-11 min-h-11 flex items-center justify-center text-slate-500 hover:text-slate-700 hover:bg-slate-200/60 rounded-lg transition-colors"
            title="إغلاق"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Content */}
        <div ref={contentRef} className="midone-dialog-content p-4 sm:p-6 overflow-y-auto overscroll-contain min-h-0 flex-1">{children}</div>
      </div>
    </div>
  );
};
