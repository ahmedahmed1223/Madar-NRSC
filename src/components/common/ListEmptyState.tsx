import { useUiStyle } from '../../hooks/useUiStyle';

interface Props {
  message: string;
  action?: { label: string; run: () => void };
}

/** A filtered list can offer a way back to its records, alongside the reason it is empty. */
export function ListEmptyState({ message, action }: Props) {
  const { isClassic } = useUiStyle();
  return (
    <div className={isClassic
      ? 'col-span-full flex flex-col items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-8 text-center'
      : 'col-span-full flex flex-col items-center gap-3 rounded-2xl border border-dashed border-slate-300/80 bg-white px-5 py-8 text-center shadow-2xs sm:py-10'}>
      <p role="status" className="text-sm font-semibold text-slate-700">{message}</p>
      {action && (
        <button
          type="button"
          onClick={action.run}
          className={isClassic
            ? 'min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-blue-700 hover:bg-blue-50'
            : 'min-h-11 rounded-xl border border-slate-200 bg-slate-50 px-4 text-sm font-semibold text-blue-700 transition-colors hover:border-blue-300 hover:bg-blue-50'}
        >
          {action.label}
        </button>
      )}
    </div>
  );
}
