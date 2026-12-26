import { Search, X } from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';
import {
  buildVocabulary, completeQuery, didYouMean, matchingRecentSearches, normalizeSearchText, FEW_RESULTS,
} from '../../shared/arabicSearch';
import { clearRecentSearches, loadRecentSearches, rememberSearch } from '../../services/recentSearches';
import { DidYouMean, SearchHints, type SearchHint } from '../common/SearchHints';
import { archiveSampleMatches, spellingAlternative, type ArchiveSearchMode } from './archiveSearchSupport';

interface ArchiveSearchProps {
  userId: string;
  recentScope: string;
  mode: ArchiveSearchMode;
  input: string;
  query: string;
  placeholder: string;
  sample: string[][];
  resultCount?: number;
  providerSpelling?: boolean;
  onInput: (input: string) => void;
  onSearch: (query: string) => void;
  onClear: () => void;
  styles: { field: string; primary: string; button: string };
}

export function ArchiveSearch({
  userId, recentScope, mode, input, query, placeholder, sample, resultCount, providerSpelling,
  onInput, onSearch, onClear, styles,
}: ArchiveSearchProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const hintsId = useId();
  const [showHints, setShowHints] = useState(false);
  const [recent, setRecent] = useState(() => loadRecentSearches(userId, recentScope));
  const vocabulary = useMemo(() => buildVocabulary(sample.flat()), [sample]);
  const correction = useMemo(() => {
    if (resultCount === undefined || resultCount > FEW_RESULTS || !query || input.trim() !== query) return null;
    const suggested = didYouMean(query, vocabulary);
    if (!suggested) return null;
    const prior = sample.filter(fields => archiveSampleMatches(mode, query, fields)).length;
    return sample.filter(fields => archiveSampleMatches(mode, suggested, fields)).length > prior ? suggested : null;
  }, [input, mode, query, resultCount, sample, vocabulary]);
  const alternate = !correction && providerSpelling && resultCount === 0 && input.trim() === query ? spellingAlternative(query) : null;
  const hints = useMemo(() => {
    if (!showHints) return [];
    const recentHints: SearchHint[] = matchingRecentSearches(recent, input, input.trim() ? 2 : 5)
      .map(value => ({ kind: 'recent', query: value }));
    const completions: SearchHint[] = completeQuery(input, vocabulary, 10)
      .filter(candidate => sample.some(fields => archiveSampleMatches(mode, candidate.query, fields)))
      .filter(candidate => !recentHints.some(hint => normalizeSearchText(hint.query) === normalizeSearchText(candidate.query)))
      .slice(0, 4)
      .map(candidate => ({ kind: 'completion', query: candidate.query, label: candidate.word }));
    return [...completions, ...recentHints];
  }, [showHints, input, mode, recent, sample, vocabulary]);

  function submit(value: string) {
    const next = value.trim().slice(0, 200);
    setShowHints(false);
    if (next && (mode !== 'transcripts' || next.length >= 2)) setRecent(rememberSearch(userId, recentScope, next));
    onSearch(next);
  }

  return <div className="min-w-0 space-y-2" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setShowHints(false);
  }}>
    <form role="search" aria-label="البحث في الأرشيف" onSubmit={event => { event.preventDefault(); submit(input); }}
      className="flex min-w-0 flex-wrap items-end gap-2">
      <label className="flex min-w-0 flex-[1_1_10rem] flex-col gap-1 text-sm font-semibold text-slate-800">عبارة البحث
        <input ref={inputRef} type="search" placeholder={placeholder} className={styles.field + ' w-full'} value={input} maxLength={200}
          aria-controls={hints.length ? hintsId : undefined} onFocus={() => setShowHints(true)} onClick={() => setShowHints(true)}
          onChange={event => { setShowHints(true); onInput(event.target.value); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.key !== 'ArrowDown' || !hints.length) return;
            const suggestion = document.getElementById(hintsId)?.querySelector<HTMLButtonElement>('button[data-hint]');
            if (suggestion) { event.preventDefault(); suggestion.focus(); }
          }} />
      </label>
      <button type="submit" className={styles.primary}><Search size={16} aria-hidden="true" />بحث</button>
      {(input || query) && <button type="button" className={styles.button} onClick={() => {
        // Keep rows still on the first click after clearing: blur would collapse the recent
        // searches between pointerdown and pointerup and move the selected preview button.
        onClear(); inputRef.current?.focus(); setShowHints(false);
      }}>
        <X size={16} aria-hidden="true" />مسح البحث
      </button>}
    </form>
    <SearchHints id={hintsId} hints={hints} inputRef={inputRef} onPick={value => { inputRef.current?.focus(); submit(value); }}
      onClearRecent={() => { clearRecentSearches(userId, recentScope); setRecent([]); inputRef.current?.focus(); }} />
    <DidYouMean suggestion={correction} onPick={value => { submit(value); inputRef.current?.focus(); }} />
    {alternate && <button type="button" className={styles.button} onClick={() => { submit(alternate); inputRef.current?.focus(); }}>
      جرّب البحث بصيغة <bdi className="min-w-0 wrap-anywhere">{alternate}</bdi>
    </button>}
  </div>;
}
