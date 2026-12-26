import type { CaptureMessageResponse } from '../lib/messages';

const BUTTON_ATTR = 'data-enformesis-trap-btn';

function detectStudy4Skill(): 'listening' | 'reading' {
  const title = `${document.title} ${window.location.pathname}`.toLowerCase();
  if (title.includes('listening')) return 'listening';
  return 'reading';
}

function injectTrapButtons() {
  if (!window.location.pathname.toLowerCase().includes('/results')) return;

  // Defensive structural selectors across Study4 result/explanation items
  const wrongItems = document.querySelectorAll(
    '.result-answers-item, .question-item-wrapper, [data-question-id]',
  );

  wrongItems.forEach((item) => {
    if (item.querySelector(`[${BUTTON_ATTR}]`)) return;

    const text = item.textContent || '';
    const isWrong =
      item.classList.contains('wrong') ||
      item.querySelector('.text-danger, .answer-wrong, .fa-times') !== null ||
      /sai|incorrect/i.test(text);
    if (!isWrong) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute(BUTTON_ATTR, '1');
    btn.textContent = '+ Save Trap to Enformesis SRS';
    btn.style.cssText = [
      'margin: 6px 0 2px 0',
      'padding: 4px 10px',
      'border-radius: 999px',
      'border: 1px solid #C7D2FE',
      'background: #EEF2FF',
      'color: #3730A3',
      'font-size: 11px',
      'font-weight: 600',
      'cursor: pointer',
      'font-family: Inter, sans-serif',
    ].join(';');

    btn.onclick = async (e) => {
      e.stopPropagation();
      btn.disabled = true;
      btn.textContent = 'Saving…';

      const correctEl = item.querySelector('.text-success, .correct-answer, [data-correct-answer]');
      const userEl = item.querySelector('.text-danger, .user-answer');
      const extractedCorrect = (correctEl?.textContent || '').replace(/^.*?:/, '').trim();
      const correctAnswer = extractedCorrect || 'Review answer';
      const userAnswer = (userEl?.textContent || '').replace(/^.*?:/, '').trim() || null;
      const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 400);
      const skill = detectStudy4Skill();

      const res = (await chrome.runtime.sendMessage({
        type: 'CAPTURE_MISTAKE',
        skill,
        questionType: skill === 'listening' ? 'listening_spelling' : 'tfng',
        promptSnippet: snippet || document.title,
        userAnswer,
        correctAnswer,
        trapNote: 'Captured from Study4 results page',
        sourceSite: 'study4',
        sourceTitle: document.title,
        sourceUrl: window.location.href,
        alsoCreateVocabCard: Boolean(extractedCorrect) && extractedCorrect.length <= 40,
      })) as CaptureMessageResponse;

      if (res?.ok) {
        btn.textContent = 'Saved to SRS ✓';
        btn.style.background = '#ECFDF5';
        btn.style.color = '#047857';
        btn.style.borderColor = '#A7F3D0';
      } else {
        btn.disabled = false;
        btn.textContent = 'Retry Save Trap';
      }
    };

    item.appendChild(btn);
  });
}

export default defineContentScript({
  matches: ['https://study4.com/*', 'https://*.study4.com/*'],
  main() {
    injectTrapButtons();
    const observer = new MutationObserver(() => injectTrapButtons());
    observer.observe(document.body, { childList: true, subtree: true });
  },
});
