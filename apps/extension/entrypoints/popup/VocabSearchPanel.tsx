import { useState } from 'react';
import { resolveCanonicalCaptureTerm } from '@enformesis/shared';
import { playPronunciation } from '../../lib/audioPlayer';
import {
  buildBreadcrumbs,
  extractRootHint,
  normalizeLookupTerm,
  tokenizeDefinitionText,
  type LookupFrame,
} from '../../lib/popoverHistory';
import type { RecentLookupItem } from '../../lib/recentLookups';
import type { ExtensionSettings } from '../../lib/storage';

interface InteractiveTextProps {
  text: string;
  onDrillWord: (word: string, contextSentence: string) => void;
}

function InteractiveDefinitionText({ text, onDrillWord }: InteractiveTextProps) {
  const tokens = tokenizeDefinitionText(text);
  return (
    <>
      {tokens.map((token, idx) => {
        if (token.kind === 'text') {
          return <span key={idx}>{token.value}</span>;
        }
        if (token.isStopWord) {
          return (
            <span
              key={idx}
              className="word-stop"
              onDoubleClick={(e) => {
                e.stopPropagation();
                onDrillWord(token.lookupTerm, text);
              }}
            >
              {token.value}
            </span>
          );
        }
        return (
          <button
            key={idx}
            type="button"
            className="word-token"
            title={`Look up “${token.lookupTerm}”`}
            onClick={(e) => {
              e.stopPropagation();
              onDrillWord(token.lookupTerm, text);
            }}
          >
            {token.value}
          </button>
        );
      })}
    </>
  );
}

export interface VocabSearchPanelProps {
  stack: LookupFrame[];
  recentLookups: RecentLookupItem[];
  settings: ExtensionSettings;
  saving: boolean;
  onSelectRecent: (term: string) => void;
  onClearRecent: () => void;
  onBack: () => void;
  onJumpFrame: (index: number) => void;
  onDrillWord: (word: string, contextSentence: string) => void;
  onContextChange: (frameId: number, contextSentence: string) => void;
  onSaveFrame: (frame: LookupFrame, keepExactForm?: boolean) => void;
}

export function VocabSearchPanel({
  stack,
  recentLookups,
  settings,
  saving,
  onSelectRecent,
  onClearRecent,
  onBack,
  onJumpFrame,
  onDrillWord,
  onContextChange,
  onSaveFrame,
}: VocabSearchPanelProps) {
  const [audioBusy, setAudioBusy] = useState<'uk' | 'us' | null>(null);
  const [audioErr, setAudioErr] = useState<string | null>(null);
  const [contextOpenForFrame, setContextOpenForFrame] = useState<number | null>(null);

  const currentFrame = stack[stack.length - 1] ?? null;

  if (!currentFrame) {
    return (
      <div className="search-idle">
        {recentLookups.length > 0 ? (
          <div className="recent-section">
            <div className="section-head">
              <span className="section-label">Recent lookups</span>
              <button type="button" className="link-btn" onClick={onClearRecent}>
                Clear
              </button>
            </div>
            <div className="chip-list">
              {recentLookups.map((item) => (
                <button
                  key={item.term}
                  type="button"
                  className={item.saved ? 'recent-chip recent-chip-saved' : 'recent-chip'}
                  onClick={() => onSelectRecent(item.term)}
                >
                  <span>{item.term}</span>
                  {item.saved && <span className="chip-check">✓</span>}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="empty-hint">
            <div className="empty-title">Instant dictionary &amp; vocab capture</div>
            <div className="sub">
              Type any word or phrase above and press Enter for IPA, audio, meanings &amp; 1-click
              save.
            </div>
          </div>
        )}
      </div>
    );
  }

  const breadcrumbs = buildBreadcrumbs(stack);
  const entries = currentFrame.lookupData?.entries ?? [];
  const primary = entries[0];
  const secondaryEntries = entries.slice(1, 3);
  const firstDef = primary?.en_defs[0];
  const dictionaryExample = primary?.examples[0] ?? null;
  const canonical = resolveCanonicalCaptureTerm(currentFrame.term, currentFrame.lookupData);
  const rootHint = extractRootHint(currentFrame.term, currentFrame.lookupData?.lemma, firstDef);
  const isRedundantBaseHint =
    canonical.isLemmatized &&
    rootHint !== null &&
    rootHint.toLowerCase() === canonical.term.toLowerCase();
  const showRootHint =
    rootHint !== null &&
    !isRedundantBaseHint &&
    !stack.some((f) => f.term.toLowerCase() === rootHint.toLowerCase());
  const collocations = currentFrame.lookupData?.collocations ?? [];
  const synonyms = currentFrame.lookupData?.ielts_synonyms ?? [];
  const cefr = currentFrame.lookupData?.cefr ?? null;
  const awlSublist = currentFrame.lookupData?.awl_sublist ?? null;
  const wordFamily = (currentFrame.lookupData?.word_family ?? [])
    .filter((w) => w.trim().toLowerCase() !== currentFrame.term.trim().toLowerCase())
    .slice(0, 6);
  const isContextOpen =
    contextOpenForFrame === currentFrame.id || currentFrame.contextSentence.trim().length > 0;

  const handlePlay = async (accent: 'uk' | 'us') => {
    setAudioBusy(accent);
    setAudioErr(null);
    const res = await playPronunciation(canonical.term || currentFrame.term, accent);
    setAudioBusy(null);
    if (!res.ok) {
      setAudioErr(res.error);
    }
  };

  return (
    <div className="result-card">
      {breadcrumbs.length > 0 && (
        <div className="crumbs" aria-label="Lookup history">
          <button
            type="button"
            className="crumb-back"
            aria-label="Back to previous word"
            title="Back to previous word"
            onClick={onBack}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.3"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M12 19l-7-7 7-7" />
              <path d="M19 12H5" />
            </svg>
          </button>
          {breadcrumbs.map((crumb, idx) => (
            <span key={idx} className="crumb-item">
              {idx > 0 && <span className="crumb-sep">›</span>}
              {crumb.kind === 'ellipsis' ? (
                <span className="crumb-sep">…</span>
              ) : crumb.isCurrent ? (
                <span className="crumb-current">{crumb.term}</span>
              ) : (
                <button
                  type="button"
                  className="crumb-btn"
                  onClick={() => onJumpFrame(crumb.index)}
                >
                  {crumb.term}
                </button>
              )}
            </span>
          ))}
        </div>
      )}

      <div className="result-head">
        <div className="result-word-row">
          <span className="result-word">{currentFrame.term}</span>
          {primary?.pos && <span className="pos-badge">{primary.pos}</span>}
          {cefr && <span className="level-badge">{cefr}</span>}
          {awlSublist && <span className="level-badge">AWL {awlSublist}</span>}
          {canonical.isLemmatized && <span className="base-badge">base: {canonical.term}</span>}
        </div>
        <div className="audio-row">
          <button
            type="button"
            className="audio-pill"
            disabled={audioBusy !== null}
            onClick={() => void handlePlay('uk')}
            title="Play UK pronunciation"
          >
            <span>{audioBusy === 'uk' ? '…' : '🔊'}</span>
            <span>UK</span>
            {primary?.ipa_uk && <span className="ipa">{primary.ipa_uk}</span>}
          </button>
          <button
            type="button"
            className="audio-pill"
            disabled={audioBusy !== null}
            onClick={() => void handlePlay('us')}
            title="Play US pronunciation"
          >
            <span>{audioBusy === 'us' ? '…' : '🔊'}</span>
            <span>US</span>
            {primary?.ipa_us && <span className="ipa">{primary.ipa_us}</span>}
          </button>
        </div>
        {audioErr && <div className="err">{audioErr}</div>}
      </div>

      {currentFrame.lookupState === 'loading' && (
        <div className="loading-text">Looking up definition…</div>
      )}

      {currentFrame.lookupState === 'error' && (
        <div className="err">Offline or dictionary unavailable — you can still save this word.</div>
      )}

      {currentFrame.lookupState === 'loaded' && (
        <div className="result-body">
          {primary ? (
            <>
              <div className="def-block">
                {primary.en_defs.slice(0, 2).map((def, idx) => (
                  <p key={idx} className={idx === 0 ? 'def-en' : 'def-en def-en-secondary'}>
                    <InteractiveDefinitionText text={def} onDrillWord={onDrillWord} />
                  </p>
                ))}
              </div>

              {showRootHint && (
                <div className="root-row">
                  <button
                    type="button"
                    className="root-btn"
                    onClick={() =>
                      onDrillWord(rootHint, currentFrame.contextSentence || firstDef || '')
                    }
                  >
                    Root: {rootHint} →
                  </button>
                </div>
              )}

              {settings.showVietnamese && primary.vi_defs.length > 0 && (
                <div className="vi-box">
                  <span className="vi-label">VI</span>
                  <span>{primary.vi_defs.join('; ')}</span>
                </div>
              )}

              {secondaryEntries.length > 0 && (
                <div className="alt-senses">
                  {secondaryEntries.map((entry, idx) =>
                    entry.en_defs[0] ? (
                      <div key={`${entry.pos}-${idx}`} className="alt-sense-row">
                        {entry.pos && (
                          <span className="pos-badge pos-badge-muted">{entry.pos}</span>
                        )}
                        <span className="alt-sense-text">
                          <InteractiveDefinitionText
                            text={entry.en_defs[0]}
                            onDrillWord={onDrillWord}
                          />
                        </span>
                      </div>
                    ) : null,
                  )}
                </div>
              )}

              {(collocations.length > 0 || synonyms.length > 0 || wordFamily.length > 0) && (
                <div className="chip-list">
                  {collocations.slice(0, 4).map((col) => (
                    <span key={`col-${col}`} className="tag-chip">
                      {col}
                    </span>
                  ))}
                  {synonyms.slice(0, 4).map((syn) => (
                    <button
                      key={`syn-${syn}`}
                      type="button"
                      className="syn-chip"
                      title={`Look up “${syn}”`}
                      onClick={() => {
                        const norm = normalizeLookupTerm(syn);
                        if (norm) onDrillWord(norm, firstDef || '');
                      }}
                    >
                      ≈ {syn}
                    </button>
                  ))}
                  {wordFamily.map((member) => (
                    <button
                      key={`fam-${member}`}
                      type="button"
                      className="fam-chip"
                      title={`Word family: look up “${member}”`}
                      onClick={() => {
                        const norm = normalizeLookupTerm(member);
                        if (norm) onDrillWord(norm, firstDef || '');
                      }}
                    >
                      {member}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="sub">
              No dictionary entry found — you can still save it to your deck.
            </div>
          )}
        </div>
      )}

      {/* Optional Example Sentence for Fill-in-the-Blank card generation */}
      <div className="context-section">
        {!isContextOpen ? (
          <div className="context-toggle-row">
            <button
              type="button"
              className="link-btn"
              onClick={() => setContextOpenForFrame(currentFrame.id)}
            >
              + Add example sentence (creates Fill-in-the-Blank card)
            </button>
          </div>
        ) : (
          <div className="context-editor">
            <div className="section-head">
              <span className="section-label">Example sentence (optional)</span>
              {dictionaryExample && currentFrame.contextSentence.trim() !== dictionaryExample && (
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => onContextChange(currentFrame.id, dictionaryExample)}
                >
                  Use example
                </button>
              )}
            </div>
            <textarea
              className="context-input"
              rows={2}
              maxLength={600}
              value={currentFrame.contextSentence}
              onChange={(e) => onContextChange(currentFrame.id, e.target.value)}
              placeholder={`e.g. Write a sentence containing “${currentFrame.term}”…`}
            />
          </div>
        )}
      </div>

      <div className="result-actions">
        <button
          type="button"
          className={currentFrame.saved ? 'btn btn-saved save-btn' : 'btn btn-primary save-btn'}
          disabled={saving || currentFrame.lookupState === 'loading'}
          onClick={() => onSaveFrame(currentFrame, false)}
        >
          {saving
            ? 'Saving…'
            : currentFrame.saved
              ? '✓ Saved to Vocab Bank'
              : canonical.isLemmatized
                ? `+ Save “${canonical.term}” to Vocab Bank`
                : '+ Save to Vocab Bank'}
        </button>
        {canonical.isLemmatized &&
          !currentFrame.saved &&
          !saving &&
          currentFrame.lookupState !== 'loading' && (
            <button
              type="button"
              className="exact-save-btn"
              onClick={() => onSaveFrame(currentFrame, true)}
            >
              Save exact “{currentFrame.term}” instead
            </button>
          )}
      </div>

      {currentFrame.statusMessage && <p className="msg">{currentFrame.statusMessage}</p>}
      {currentFrame.errorMessage && <p className="err">{currentFrame.errorMessage}</p>}
    </div>
  );
}
