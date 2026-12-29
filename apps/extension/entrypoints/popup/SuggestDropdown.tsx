import { splitPrefixHighlight, type SuggestItem } from '@enformesis/shared';

interface SuggestDropdownProps {
  id: string;
  query: string;
  suggestions: SuggestItem[];
  activeIndex: number;
  showVietnamese: boolean;
  onHighlight: (index: number) => void;
  onSelect: (term: string) => void;
}

export function SuggestDropdown({
  id,
  query,
  suggestions,
  activeIndex,
  showVietnamese,
  onHighlight,
  onSelect,
}: SuggestDropdownProps) {
  if (suggestions.length === 0) return null;

  return (
    <ul id={id} role="listbox" aria-label="Word suggestions" className="suggest-dropdown">
      {suggestions.map((item, idx) => {
        const isActive = idx === activeIndex;
        const { match, rest } = splitPrefixHighlight(item.term, query);
        return (
          <li
            key={item.term}
            id={`${id}-opt-${idx}`}
            role="option"
            aria-selected={isActive}
            className={isActive ? 'suggest-item suggest-item-active' : 'suggest-item'}
            onMouseEnter={() => onHighlight(idx)}
            onMouseDown={(e) => {
              e.preventDefault();
              onSelect(item.term);
            }}
          >
            <div className="suggest-main">
              <span className="suggest-term">
                {match && <strong className="suggest-match">{match}</strong>}
                <span>{rest}</span>
              </span>
              {item.pos && <span className="suggest-pos">{item.pos}</span>}
            </div>
            {showVietnamese && item.vi_preview && (
              <span className="suggest-preview">{item.vi_preview}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
