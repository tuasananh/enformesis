export const POPOVER_CSS = `
  :host { all: initial; }
  .enf-card {
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    width: 332px;
    max-height: calc(100vh - 16px);
    display: flex;
    flex-direction: column;
    background: #FAF9F5;
    color: #1C1917;
    border: 1px solid #E7E5E4;
    border-radius: 16px;
    box-shadow: 0 18px 40px rgba(28, 25, 23, 0.18);
    overflow: hidden;
    font-size: 13px;
    line-height: 1.45;
  }
  .enf-head {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 14px;
    background: #3730A3;
    color: #FAF9F5;
  }
  .enf-head-left {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .enf-back {
    flex-shrink: 0;
    background: rgba(255, 255, 255, 0.14);
    border: none;
    color: #FAF9F5;
    cursor: pointer;
    font-size: 13px;
    font-weight: 700;
    line-height: 1;
    padding: 4px 7px;
    border-radius: 6px;
  }
  .enf-back:hover { background: rgba(255, 255, 255, 0.26); }
  .enf-word {
    font-weight: 700;
    font-size: 15px;
    letter-spacing: -0.01em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .enf-close {
    flex-shrink: 0;
    background: transparent;
    border: none;
    color: #E0E7FF;
    cursor: pointer;
    font-size: 15px;
    padding: 2px 6px;
    border-radius: 6px;
  }
  .enf-close:hover { background: rgba(255,255,255,0.16); }
  .enf-crumbs-slot { flex-shrink: 0; }
  .enf-crumbs {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: nowrap;
    overflow: hidden;
    padding: 5px 14px;
    background: #EEF2FF;
    border-bottom: 1px solid #E0E7FF;
    font-size: 11px;
    line-height: 1.3;
  }
  .enf-crumb {
    background: transparent;
    border: none;
    padding: 1px 3px;
    border-radius: 4px;
    color: #4338CA;
    font-family: inherit;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
    max-width: 110px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .enf-crumb:hover {
    background: #E0E7FF;
    text-decoration: underline;
  }
  .enf-crumb-current {
    color: #312E81;
    font-weight: 700;
    max-width: 115px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .enf-crumb-sep,
  .enf-crumb-ellipsis {
    color: #818CF8;
    flex-shrink: 0;
    user-select: none;
  }
  .enf-body {
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    overflow-y: auto;
    min-height: 0;
  }
  .enf-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .enf-ipa { font-family: ui-monospace, monospace; font-size: 11px; color: #57534E; }
  .enf-pos {
    font-size: 10px; font-weight: 600; text-transform: uppercase;
    padding: 2px 6px; border-radius: 999px; background: #EEF2FF; color: #3730A3;
  }
  .enf-audio {
    border: 1px solid #D6D3D1; background: #FFF; border-radius: 999px;
    font-size: 11px; padding: 2px 8px; cursor: pointer; color: #1C1917;
  }
  .enf-audio:hover { background: #F5F5F4; }
  .enf-en { color: #292524; margin: 0; }
  .enf-word-token {
    border-radius: 4px;
    cursor: pointer;
    transition: background-color 0.12s ease, color 0.12s ease;
  }
  .enf-word-token:hover {
    background: #EEF2FF;
    color: #3730A3;
    text-decoration: underline;
    text-decoration-style: dotted;
    text-underline-offset: 2px;
  }
  .enf-word-stop {
    cursor: text;
  }
  .enf-root-row {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .enf-root-btn {
    border: 1px solid #C7D2FE;
    background: #FFFFFF;
    color: #3730A3;
    border-radius: 999px;
    padding: 2px 9px;
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }
  .enf-root-btn:hover {
    background: #EEF2FF;
    border-color: #A5B4FC;
  }
  .enf-vi {
    margin: 0; padding: 7px 10px; border-radius: 10px;
    background: #EEF2FF; color: #312E81; font-weight: 500;
  }
  .enf-ctx-wrap {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .enf-ctx-label {
    margin: 0;
    font-size: 10.5px;
    font-weight: 600;
    color: #78716C;
  }
  .enf-ctx {
    margin: 0; font-family: Georgia, serif; font-style: italic;
    font-size: 12px; color: #57534E;
  }
  .enf-empty {
    margin: 0;
    padding: 8px 10px;
    border-radius: 10px;
    background: #F5F5F4;
    border: 1px dashed #D6D3D1;
    color: #57534E;
    font-size: 12px;
    line-height: 1.4;
  }
  .enf-pin-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 10px;
    border-radius: 10px;
    background: #FFFBEB;
    border: 1px solid #FDE68A;
    color: #92400E;
    font-size: 11.5px;
  }
  .enf-pin-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }
  .enf-pin-cancel {
    flex-shrink: 0;
    border: 1px solid #FCD34D;
    background: #FFFFFF;
    color: #92400E;
    border-radius: 999px;
    padding: 2px 8px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }
  .enf-pin-cancel:hover { background: #FEF3C7; }
  .enf-actions {
    flex-shrink: 0;
    display: flex; gap: 6px; padding: 10px 14px;
    border-top: 1px solid #E7E5E4; background: #FFFFFF;
  }
  .enf-btn {
    flex: 1; border: none; border-radius: 10px; padding: 8px 10px;
    font-size: 12px; font-weight: 600; cursor: pointer;
  }
  .enf-btn-primary { background: #3730A3; color: #FFFFFF; }
  .enf-btn-primary:hover { background: #312E81; }
  .enf-btn-primary:disabled { opacity: 0.6; cursor: default; }
  .enf-btn-sec { background: #F5F5F4; color: #1C1917; border: 1px solid #E7E5E4; }
  .enf-btn-sec:hover { background: #E7E5E4; }
  .enf-status { font-size: 11px; color: #059669; font-weight: 600; margin: 0; }
  .enf-error { font-size: 11px; color: #DC2626; margin: 0; }
  .enf-thinking {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 11px;
    border-radius: 10px;
    background: linear-gradient(90deg, #EEF2FF 0%, #E0E7FF 50%, #EEF2FF 100%);
    background-size: 200% 100%;
    animation: enf-shimmer 1.6s ease-in-out infinite;
    color: #3730A3;
    font-size: 12px;
    font-weight: 600;
  }
  .enf-thinking-left { display: flex; align-items: center; gap: 6px; }
  .enf-spin {
    display: inline-block;
    animation: enf-pulse-spin 1.4s linear infinite;
    font-size: 13px;
  }
  .enf-elapsed {
    font-family: ui-monospace, monospace;
    font-size: 11px;
    color: #6366F1;
    font-weight: 500;
  }
  .enf-ai-box {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 9px 11px;
    border-radius: 11px;
    background: #EEF2FF;
    color: #312E81;
  }
  .enf-ai-vi { margin: 0; font-weight: 600; font-size: 12.5px; line-height: 1.45; }
  .enf-ai-en { margin: 0; font-size: 11.5px; color: #4338CA; line-height: 1.4; }
  .enf-chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .enf-chip {
    font-family: inherit;
    font-size: 11px;
    padding: 2px 7px;
    border-radius: 999px;
    background: rgba(255, 255, 255, 0.85);
    color: #3730A3;
    border: 1px solid #C7D2FE;
    cursor: pointer;
  }
  .enf-chip:hover {
    background: #FFFFFF;
    border-color: #818CF8;
  }
  @keyframes enf-shimmer {
    0% { background-position: 200% 0; }
    100% { background-position: -200% 0; }
  }
  @keyframes enf-pulse-spin {
    0% { transform: rotate(0deg) scale(1); }
    50% { transform: rotate(180deg) scale(1.15); }
    100% { transform: rotate(360deg) scale(1); }
  }
`;
