import React, { useState } from 'react';
import { AlertCircle, ArrowRight, Lock, Moon, Sun } from 'lucide-react';

interface WorkspaceAccessGateProps {
  theme: 'light' | 'dark';
  onChangeTheme: (next: 'light' | 'dark') => void;
  onUnlock: (token: string) => void;
  setupRequired?: boolean;
  initialError?: string | null;
}

export const WorkspaceAccessGate: React.FC<WorkspaceAccessGateProps> = ({
  theme,
  onChangeTheme,
  onUnlock,
  setupRequired = false,
  initialError = null,
}) => {
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [isSetupMode, setIsSetupMode] = useState(setupRequired);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(initialError);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = passcode.trim();
    if (!trimmed) {
      setError(
        isSetupMode
          ? 'Choose an access key (at least 8 characters) to protect drawing audits.'
          : 'Enter the workspace access key provided by your host.',
      );
      return;
    }

    if (isSetupMode) {
      if (trimmed.length < 8) {
        setError('Access key must be at least 8 characters long.');
        return;
      }
      if (trimmed !== confirmPasscode.trim()) {
        setError('Access keys do not match. Please re-enter and confirm.');
        return;
      }
    }

    setSubmitting(true);
    setError(null);
    try {
      const endpoint = isSetupMode ? '/api/auth/setup' : '/api/auth/verify';
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: trimmed }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        authenticated?: boolean;
        setupRequired?: boolean;
        token?: string;
        error?: string;
      };

      if (data.setupRequired && !isSetupMode) {
        setIsSetupMode(true);
        setError(data.error || 'No access key is configured yet. Create one below to continue.');
        return;
      }

      if (response.status === 409 && isSetupMode) {
        setIsSetupMode(false);
        setConfirmPasscode('');
        setError(data.error || 'An access key is already set. Enter it to unlock the workspace.');
        return;
      }

      if (!response.ok || !data.authenticated || !data.token) {
        setError(data.error || 'Invalid workspace access key. Please try again.');
        return;
      }

      setPasscode('');
      setConfirmPasscode('');
      onUnlock(data.token);
    } catch {
      setError('Could not reach the audit server. Please check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-blueprint-mosaic text-slate-900 dark:text-slate-100 transition-colors duration-200">
      <header className="h-16 shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-8 flex items-center justify-between gap-4">
        <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-50">
          Drawing Audit
        </span>

        <div
          role="radiogroup"
          aria-label="Interface theme"
          className="relative grid grid-cols-2 w-[148px] shrink-0 p-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg select-none"
        >
          <span
            aria-hidden="true"
            className={`pointer-events-none absolute top-1 bottom-1 left-1 w-[calc(50%-0.25rem)] rounded-md bg-slate-900 dark:bg-sky-500 shadow-xs transition-transform duration-200 ease-out ${
              theme === 'dark' ? 'translate-x-full' : 'translate-x-0'
            }`}
          />
          <button
            type="button"
            role="radio"
            aria-checked={theme === 'light'}
            onClick={() => onChangeTheme('light')}
            className={`relative z-10 inline-flex items-center justify-center gap-1.5 px-2 py-1 text-xs font-semibold rounded-md transition-colors ${
              theme === 'light'
                ? 'text-white'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            <Sun className="w-3.5 h-3.5" />
            <span>Light</span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={theme === 'dark'}
            onClick={() => onChangeTheme('dark')}
            className={`relative z-10 inline-flex items-center justify-center gap-1.5 px-2 py-1 text-xs font-semibold rounded-md transition-colors ${
              theme === 'dark'
                ? 'text-slate-950'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            <Moon className="w-3.5 h-3.5" />
            <span>Dark</span>
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-700/80 rounded-xl p-8 shadow-xl">
          <div className="w-11 h-11 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center mb-5">
            <Lock className="w-5 h-5 text-slate-800 dark:text-sky-400" />
          </div>

          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50">
            {isSetupMode ? 'Set up workspace access key' : 'Workspace access required'}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            {isSetupMode
              ? 'Create a workspace access key to protect drawing audits and Gemini quota. You can also set APP_ACCESS_CODE in your server environment secrets.'
              : 'This Drawing Audit instance is protected by an access key (limited to 1 audit per hour per user). Enter the access key to upload and audit drawings.'}
          </p>

          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label
                htmlFor="workspace-access-code"
                className="block text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300 mb-1.5"
              >
                Access key
              </label>
              <input
                id="workspace-access-code"
                type="password"
                autoComplete={isSetupMode ? 'new-password' : 'current-password'}
                value={passcode}
                onChange={(e) => {
                  setPasscode(e.target.value);
                  if (error) setError(null);
                }}
                placeholder={
                  isSetupMode ? 'Choose an access key (min 8 characters)' : 'Enter workspace access key'
                }
                disabled={submitting}
                autoFocus
                className="w-full px-3.5 py-2.5 text-sm bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 dark:focus:ring-sky-500 focus:border-transparent"
              />
            </div>

            {isSetupMode && (
              <div>
                <label
                  htmlFor="workspace-access-code-confirm"
                  className="block text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300 mb-1.5"
                >
                  Confirm access key
                </label>
                <input
                  id="workspace-access-code-confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPasscode}
                  onChange={(e) => {
                    setConfirmPasscode(e.target.value);
                    if (error) setError(null);
                  }}
                  placeholder="Re-enter access key"
                  disabled={submitting}
                  className="w-full px-3.5 py-2.5 text-sm bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 dark:focus:ring-sky-500 focus:border-transparent"
                />
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2.5 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/70 text-xs text-red-700 dark:text-red-300"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400 disabled:opacity-60 disabled:cursor-not-allowed rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900"
            >
              <span>
                {submitting
                  ? isSetupMode
                    ? 'Saving access key...'
                    : 'Verifying...'
                  : isSetupMode
                    ? 'Set access key & unlock'
                    : 'Unlock workspace'}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        </div>
      </main>
    </div>
  );
};
