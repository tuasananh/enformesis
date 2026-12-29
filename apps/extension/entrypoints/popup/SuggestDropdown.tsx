import {
  splitPrefixHighlight,
  splitVietnameseHighlight,
  type SuggestItem,
} from '@enformesis/shared';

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
        const isViMatch = item.match_type === 'vi_meaning';
        const { match, rest } = isViMatch
          ? { match: '', rest: item.term }
          : splitPrefixHighlight(item.term, query);
        const viSegments =
          isViMatch && item.vi_preview ? splitVietnameseHighlight(item.vi_preview, query) : null;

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
              <span className="suggest-badges">
                {isViMatch && <span className="suggest-vi-badge">VI → EN</span>}
                {item.pos && <span className="suggest-pos">{item.pos}</span>}
              </span>
            </div>
            {(showVietnamese || isViMatch) && item.vi_preview && (
              <span className="suggest-preview">
                {viSegments
                  ? viSegments.map((seg, sIdx) =>
                      seg.highlight ? (
                        <strong key={sIdx} className="suggest-match">
                          {seg.text}
                        </strong>
                      ) : (
                        <span key={sIdx}>{seg.text}</span>
                      ),
                    )
                  : item.vi_preview}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
