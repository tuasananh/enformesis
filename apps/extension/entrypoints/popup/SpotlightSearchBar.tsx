import type { RefObject } from 'react';
import { SuggestDropdown } from './SuggestDropdown';
import { usePopupSuggest } from './usePopupSuggest';

const LISTBOX_ID = 'enformesis-popup-suggest';

interface SpotlightSearchBarProps {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  hasResults: boolean;
  showVietnamese: boolean;
  onQueryChange: (next: string) => void;
  onSubmitLookup: (term: string) => void;
  onClear: () => void;
  onOpenWebApp: () => void;
}

export function SpotlightSearchBar({
  inputRef,
  query,
  hasResults,
  showVietnamese,
  onQueryChange,
  onSubmitLookup,
  onClear,
  onOpenWebApp,
}: SpotlightSearchBarProps) {
  const suggest = usePopupSuggest();

  const handleSelectTerm = (term: string) => {
    suggest.close();
    onSubmitLookup(term);
  };

  const handleClearAll = () => {
    suggest.clear();
    onClear();
  };

  const activeDescendant =
    suggest.isOpen && suggest.activeIndex >= 0
      ? `${LISTBOX_ID}-opt-${suggest.activeIndex}`
      : undefined;

  return (
    <div className="spotlight-wrap">
      <header className="spotlight-bar">
        <button
          type="button"
          className="logo-btn"
          title="Enformesis — Reset search"
          onClick={handleClearAll}
        >
          E
        </button>

        <form
          className="search-form"
          onSubmit={(e) => {
            e.preventDefault();
            const picked =
              suggest.isOpen && suggest.activeIndex >= 0
                ? suggest.suggestions[suggest.activeIndex]
                : undefined;
            handleSelectTerm(picked ? picked.term : query);
          }}
        >
          <span className="search-icon" aria-hidden="true">
            ⌕
          </span>
          <input
            ref={inputRef}
            type="text"
            className="search-input"
            maxLength={80}
            value={query}
            role="combobox"
            aria-label="Search vocabulary"
            aria-autocomplete="list"
            aria-expanded={suggest.isOpen}
            aria-controls={suggest.isOpen ? LISTBOX_ID : undefined}
            aria-activedescendant={activeDescendant}
            onChange={(e) => {
              const next = e.target.value;
              onQueryChange(next);
              suggest.onQueryTyped(next);
            }}
            onKeyDown={(e) => {
              if (!suggest.isOpen) return;
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                suggest.moveSelection(1);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                suggest.moveSelection(-1);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                suggest.close();
              }
            }}
            onBlur={() => suggest.close()}
            placeholder="Look up English or Vietnamese…"
            autoComplete="off"
            spellCheck={false}
          />
          {(query.length > 0 || hasResults) && (
            <button
              type="button"
              className="search-clear"
              aria-label="Clear search"
              onClick={handleClearAll}
            >
              ✕
            </button>
          )}
        </form>

        <button
          type="button"
          className="open-app-btn"
          title="Open Enformesis Web App"
          aria-label="Open Enformesis Web App"
          onClick={onOpenWebApp}
        >
          ↗
        </button>
      </header>

      {suggest.isOpen && (
        <SuggestDropdown
          id={LISTBOX_ID}
          query={query}
          suggestions={suggest.suggestions}
          activeIndex={suggest.activeIndex}
          showVietnamese={showVietnamese}
          onHighlight={suggest.setActiveIndex}
          onSelect={handleSelectTerm}
        />
      )}
    </div>
  );
}
