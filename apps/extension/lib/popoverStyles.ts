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
  .enf-card[hidden] {
    display: none;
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
    width: 26px;
    height: 26px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    background: rgba(255, 255, 255, 0.14);
    border: none;
    color: #FAF9F5;
    cursor: pointer;
    border-radius: 8px;
    transition: background-color 0.12s ease;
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
    width: 26px;
    height: 26px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    background: transparent;
    border: none;
    color: #E0E7FF;
    cursor: pointer;
    border-radius: 8px;
    transition: background-color 0.12s ease;
  }
  .enf-close:hover { background: rgba(255,255,255,0.16); color: #FFFFFF; }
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
  .enf-cefr { font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 999px; background: #ECFDF5; color: #065F46; }
  .enf-col-chip { font-size: 11px; padding: 2px 7px; border-radius: 999px; background: #F5F5F4; color: #44403C; }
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
  .enf-ctx-box {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 7px 9px;
    border-radius: 10px;
    background: #F5F5F4;
    border: 1px solid #E7E5E4;
  }
  .enf-ctx-box-weak {
    background: #FFFBEB;
    border-color: #FDE68A;
  }
  .enf-ctx-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .enf-ctx-label {
    margin: 0;
    font-size: 10.5px;
    font-weight: 600;
    color: #78716C;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .enf-ctx-label-warn {
    color: #B45309;
  }
  .enf-ctx-tools {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }
  .enf-ctx-btn {
    border: 1px solid #D6D3D1;
    background: #FFFFFF;
    color: #44403C;
    border-radius: 6px;
    padding: 1px 6px;
    font-family: inherit;
    font-size: 10.5px;
    font-weight: 600;
    line-height: 1.4;
    cursor: pointer;
  }
  .enf-ctx-btn:hover {
    background: #EEF2FF;
    border-color: #A5B4FC;
    color: #3730A3;
  }
  .enf-ctx-btn-accent {
    background: #3730A3;
    border-color: #3730A3;
    color: #FFFFFF;
  }
  .enf-ctx-btn-accent:hover {
    background: #312E81;
    border-color: #312E81;
    color: #FFFFFF;
  }
  .enf-ctx {
    margin: 0; font-family: Georgia, serif; font-style: italic;
    font-size: 12px; color: #57534E;
  }
  .enf-ctx-editable {
    cursor: text;
    border-radius: 6px;
    transition: background-color 0.12s ease;
  }
  .enf-ctx-editable:hover {
    background: rgba(55, 48, 163, 0.06);
  }
  .enf-ctx-hint {
    margin: 0;
    font-size: 11px;
    color: #78716C;
    line-height: 1.35;
  }
  .enf-ctx-input {
    width: 100%;
    box-sizing: border-box;
    resize: vertical;
    min-height: 54px;
    padding: 6px 8px;
    border-radius: 8px;
    border: 1px solid #A5B4FC;
    background: #FFFFFF;
    color: #1C1917;
    font-family: inherit;
    font-size: 12px;
    line-height: 1.4;
    outline: none;
  }
  .enf-ctx-input:focus {
    border-color: #3730A3;
    box-shadow: 0 0 0 2px rgba(55, 48, 163, 0.14);
  }
  .enf-grab-bar {
    position: fixed;
    top: 14px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 2147483647;
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: calc(100vw - 24px);
    padding: 8px 12px;
    border-radius: 999px;
    background: #3730A3;
    color: #FAF9F5;
    box-shadow: 0 12px 28px rgba(28, 25, 23, 0.28);
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 12.5px;
    line-height: 1.3;
  }
  .enf-grab-dot {
    color: #C7D2FE;
    font-size: 13px;
    flex-shrink: 0;
  }
  .enf-grab-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .enf-grab-cancel {
    flex-shrink: 0;
    border: 1px solid rgba(255, 255, 255, 0.28);
    background: rgba(255, 255, 255, 0.14);
    color: #FFFFFF;
    border-radius: 999px;
    padding: 2px 9px;
    font-family: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }
  .enf-grab-cancel:hover {
    background: rgba(255, 255, 255, 0.26);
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
  .enf-base-badge {
    font-size: 11px;
    font-weight: 600;
    color: #3730A3;
    background: #EEF2FF;
    border-radius: 999px;
    padding: 1px 7px;
  }
  .enf-actions {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 10px 14px;
    border-top: 1px solid #E7E5E4;
    background: #FFFFFF;
  }
  .enf-actions-row {
    display: flex;
    gap: 6px;
  }
  .enf-exact-link {
    border: none;
    background: transparent;
    padding: 0;
    font-family: inherit;
    font-size: 11px;
    font-weight: 500;
    color: #57534E;
    text-align: center;
    cursor: pointer;
  }
  .enf-exact-link:hover {
    color: #3730A3;
    text-decoration: underline;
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
