import React, { useState } from 'react';
import { KeyRound, AlertCircle, Loader2, LogOut } from 'lucide-react';
import { authClient } from '../../services/authClient';
import { validatePasswordStrength } from '../../shared/passwords';
import { PasswordFeedback, PasswordVisibilityButton } from './PasswordFields';

interface ChangePasswordViewProps {
  forced?: boolean;
  onSubmit: (currentPassword: string, newPassword: string) => Promise<void>;
  onCancel?: () => void;
  onLogout?: () => void;
  loggingOut?: boolean;
  logoutError?: string | null;
}

export const ChangePasswordView: React.FC<ChangePasswordViewProps> = ({ forced, onSubmit, onCancel, onLogout, loggingOut, logoutError }) => {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const rules = authClient.getPasswordRules();
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const weak = validatePasswordStrength(newPassword, rules);
    if (weak || newPassword !== confirmPassword) {
      setError(weak || 'تأكيد كلمة المرور غير مطابق');
      return;
    }
    setIsSubmitting(true);
    try {
      await onSubmit(currentPassword, newPassword);
    } catch (err: any) {
      setError(err?.message || 'تعذر تغيير كلمة المرور');
    } finally {
      setIsSubmitting(false);
    }
  };

  const field = (id: string, label: string, value: string, setter: (v: string) => void, autoComplete: string) => (
    <div>
      <label htmlFor={id} className="block text-xs font-bold text-slate-700 mb-1.5">
        {label}
      </label>
      <input
        id={id}
        type={showPasswords ? 'text' : 'password'}
        required
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => setter(e.target.value)}
        className="w-full min-h-11 text-base px-3 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 text-left"
        dir="ltr"
      />
    </div>
  );

  return (
    <div className="min-h-screen bg-[#0f172a] flex items-center justify-center p-4 font-sans" dir="rtl">
      <div className="w-full max-w-sm bg-white rounded-2xl shadow-xl p-6 sm:p-8">
        <div className="flex items-center gap-3 mb-5">
          <div className="w-11 h-11 rounded-xl bg-blue-600 flex items-center justify-center">
            <KeyRound className="w-6 h-6 text-white" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-900 leading-tight">تغيير كلمة المرور</h1>
            <p className="text-xs text-slate-500">
              {forced ? 'عيّن كلمة مرور جديدة قبل المتابعة. ' : ''}الحد الأدنى {rules.minLength} أحرف حسب سياسة الحسابات.
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="flex justify-end"><PasswordVisibilityButton visible={showPasswords} onClick={() => setShowPasswords(value => !value)} /></div>
          {field('cp-current', 'كلمة المرور الحالية', currentPassword, setCurrentPassword, 'current-password')}
          {field('cp-new', 'كلمة المرور الجديدة', newPassword, setNewPassword, 'new-password')}
          {field('cp-confirm', 'تأكيد كلمة المرور الجديدة', confirmPassword, setConfirmPassword, 'new-password')}
          <PasswordFeedback password={newPassword} confirmation={confirmPassword} rules={rules} />

          {error && (
            <div role="alert" className="flex items-start gap-2 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-semibold">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting || loggingOut}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold transition-colors disabled:opacity-60"
          >
            {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>حفظ كلمة المرور</span>
          </button>

          {!forced && onCancel && (
            <button type="button" onClick={onCancel} className="w-full py-2 text-xs font-bold text-slate-500 hover:text-slate-800">
              إلغاء
            </button>
          )}
          {forced && onLogout && (
            <>
              {logoutError && <p role="alert" className="text-sm text-red-700">{logoutError}</p>}
              <button
                type="button"
                onClick={onLogout}
                disabled={loggingOut || isSubmitting}
                className="w-full min-h-11 flex items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60"
              >
                <LogOut className="w-4 h-4" aria-hidden="true" />
                <span>{loggingOut ? 'جارٍ تسجيل الخروج…' : 'تسجيل الخروج'}</span>
              </button>
            </>
          )}
        </form>
      </div>
    </div>
  );
};
