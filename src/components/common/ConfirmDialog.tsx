import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { Modal } from './Modal';

interface ConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  isDestructive?: boolean;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  confirmLabel = 'تأكيد',
  cancelLabel = 'إلغاء',
  isDestructive = true,
}) => {
  return (
    <Modal isOpen={isOpen} onClose={onClose} title={title} maxWidth="md">
      <div className="flex items-start gap-3">
        <div
          className={`p-3 rounded-xl shrink-0 ${
            isDestructive ? 'bg-red-50 text-red-600' : 'bg-amber-50 text-amber-700'
          }`}
        >
          <AlertTriangle className="size-5" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1 text-slate-700 text-sm leading-relaxed whitespace-pre-line wrap-anywhere">
          {message}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-end gap-2 pt-4 border-t border-slate-200">
        <button
          type="button"
          onClick={onClose}
          className="min-h-11 max-w-full wrap-anywhere border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 rounded-xl transition-colors"
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          onClick={() => {
            onConfirm();
            onClose();
          }}
          className={`min-h-11 max-w-full wrap-anywhere px-4 py-2 text-sm font-semibold text-white rounded-xl transition-colors ${
            isDestructive
              ? 'bg-red-600 hover:bg-red-700 shadow-xs'
              : 'bg-blue-600 hover:bg-blue-700 shadow-xs'
          }`}
        >
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
};
