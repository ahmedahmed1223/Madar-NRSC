// Frequent utility words from className literals in views and components.
// This is a compression dictionary, not an allow-list. New classes, arbitrary
// values, RTL variants and whitespace survive verbatim behind the ~ escape.
const words = `items-center text-slate-600 text-slate-700 font-semibold border-slate-200 font-bold text-xs text-sm
rounded-lg border-slate-300 flex-wrap min-h-11 border min-w-0 text-slate-500 rounded-xl justify-between text-slate-900
text-slate-800 inline-flex gap-2 bg-white flex disabled:opacity-50 text-blue-700 text-2xs tabular-nums space-y-2
focus-visible:outline-blue-600 hover:bg-slate-50 text-white shrink-0 focus-visible:outline-2 justify-center break-words
transition-colors cursor-pointer bg-slate-50 w-full gap-1 grid text-blue-800 sm:grid-cols-2 block space-y-3
hover:bg-blue-700 text-amber-800 gap-1.5 leading-relaxed rounded-md hover:bg-slate-100 text-rose-700 px-3 rounded-2xl
hover:bg-blue-50 bg-blue-600 border-t hover:underline divide-slate-200 focus:ring-blue-500 text-center space-y-1
font-mono border-slate-100 place-items-center text-start rounded-full focus:outline-hidden items-start text-amber-900
focus:border-blue-500 space-y-4 wrap-anywhere bg-slate-100 gap-3 whitespace-pre-wrap text-rose-800 whitespace-nowrap
py-2 focus:ring-2 divide-y px-2 border-b max-w-full overflow-y-auto size-4 pointer-events-none text-slate-300
bg-amber-50 placeholder:text-slate-400 shadow-2xs flex-1 border-blue-200 text-blue-600 absolute mt-1 grid-cols-1
transition-all overflow-hidden underline bg-blue-50 sm:col-span-2 disabled:opacity-60 text-base border-amber-200
focus-visible:ring-2 grid-cols-2 font-normal font-medium border-slate-200/90 -translate-y-1/2 sm:min-h-9 overflow-auto
hover:text-blue-700 truncate focus-visible:outline-offset-2 text-emerald-700 relative disabled:opacity-40 h-3.5
text-emerald-800 w-3.5 rounded flex-col items-baseline py-0.5 divide-slate-100 hover:bg-rose-50 border-rose-200 min-h-10
min-w-11 px-2.5 sr-only justify-end py-2.5 border-dashed hover:bg-blue-100 px-4 border-amber-300 leading-5
sm:grid-cols-3 items-end sm:items-center accent-blue-700 py-1.5 text-lg focus-visible:ring-blue-600 text-xl hidden
gap-y-1 bg-rose-50 workspace-actions text-right leading-6 lg:pointer-fine:min-h-9 bg-emerald-50 bg-blue-700
aria-pressed:bg-blue-50 text-amber-700 workspace-heading overflow-x-auto space-y-1.5 text-red-700 whitespace-pre-line
py-3 text-blue-900 lg:grid-cols-3 gap-x-2 border-slate-200/80 px-1.5 mb-1 mt-2 gap-x-3 bg-slate-50/70 px-3.5 break-all
inline-block basis-full gap-4 min-h-9 py-1 mt-0.5 focus:outline-none hover:bg-slate-200 hover:bg-slate-800 col-span-full
sm:text-sm text-slate-400 bg-slate-900 border-slate-700 border-slate-800 focus-visible:outline-blue-700 space-y-5
size-11 overscroll-contain list-decimal top-1/2 md:grid-cols-2 sm:flex-row theme-fixed text-red-600 sm:text-2xl
tracking-tight accent-blue-600 hover:text-slate-900 space-y-0.5 gap-x-4 no-print disabled:opacity-30 hover:text-rose-500
gap-2.5 border-y px-1 mx-auto hover:bg-white workspace-popover-item text-emerald-900 hover:text-slate-700 midone-panel
sm:grid-cols-4 text-slate-100 xl:grid-cols-3 focus-visible:ring-blue-500 underline-offset-4 hover:text-rose-600
leading-snug pt-3 list-disc aria-pressed:text-blue-900 placeholder:text-slate-500 sm:min-h-10 ms-auto line-clamp-2
sm:inline hover:bg-slate-200/70 border-emerald-200 lg:grid-cols-4 text-slate-200 hover:text-slate-800 shadow-xs
hover:bg-blue-800 aria-pressed:text-blue-800 bg-slate-50/60 border-red-200 text-red-800 sm:hidden inset-0 sm:min-h-8
hover:bg-red-50 max-w-prose self-start text-rose-600 mt-3 size-5 hover:text-rose-700 sm:flex-wrap focus:bg-white
sm:min-w-9 start-3 font-sans max-w-3xl sm:p-4 border-blue-300 text-amber-950 pt-2 text-left border-slate-800/90
hover:text-blue-800 self-center bg-red-600 hover:border-blue-300 bg-slate-950 sm:flex bg-slate-50/80 leading-tight
lg:col-span-2 bg-slate-200 focus-visible:outline-blue-500 sm:w-auto border-slate-800/80 mb-1.5
disabled:hover:bg-transparent gap-x-5 grid-cols-3 space-y-2.5 last:border-0 lg:grid-cols-2 max-sm:w-full object-contain
gap-0.5 bg-red-50 sticky p-2.5 pb-2 animate-pulse text-rose-900 xl:table-cell ag-primary animate-spin bg-transparent
max-sm:sr-only size-3.5 text-amber-300 mb-2 p-1.5 ag-row sm:p-6 gap-y-2 border-blue-200/80 border-slate-600
border-transparent col-span-2 bg-air-panel content-start empty:hidden items-stretch sm:text-base list-inside
dark:bg-slate-900 inline border-slate-700/80 max-w-sm disabled:cursor-not-allowed hover:border-slate-200
aiw-option-check lg:hidden max-w-2xl font-extrabold hover:text-red-700 justify-self-start`.split(/\s+/);

// Only the build uses the encoder. Keep its index out of the shipped decoder.
let index: Map<string, string> | undefined;
export function packClassList(value: string): string {
  index ??= new Map(words.map((word, i) => [word, i.toString(36)]));
  return value.split(' ').map(word => index!.get(word) ?? '~' + word).join(' ');
}

// Only compiler-generated literals enter this cache, never user input.
const decoded = new Map<string, string>();
export function staticClassList(value: string): string {
  let result = decoded.get(value);
  if (result === undefined) {
    result = value.split(' ').map(token => token.startsWith('~') ? token.slice(1) : words[parseInt(token, 36)]).join(' ');
    decoded.set(value, result);
  }
  return result;
}
