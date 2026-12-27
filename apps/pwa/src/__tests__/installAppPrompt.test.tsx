import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsInstallSection } from '../components/InstallAppPrompt';
import { resetPwaInstallForTests } from '../lib/pwaInstall';
import { useUiStore } from '../store/uiStore';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

describe('IosInstallModal via SettingsInstallSection', () => {
  const originalUserAgent = navigator.userAgent;
  const originalClipboard = navigator.clipboard;
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    resetPwaInstallForTests();
    window.localStorage.clear();
    useUiStore.setState({ toastMessage: null });

    Object.defineProperty(navigator, 'userAgent', {
      value:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      configurable: true,
    });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    resetPwaInstallForTests();
    Object.defineProperty(navigator, 'userAgent', {
      value: originalUserAgent,
      configurable: true,
    });
    Object.defineProperty(navigator, 'clipboard', {
      value: originalClipboard,
      configurable: true,
    });
    vi.restoreAllMocks();
  });

  it('shows Safari first with a Copy link button followed by Share and Add to Home Screen steps', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    act(() => {
      root.render(<SettingsInstallSection />);
    });

    const openBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('How to Install'),
    );
    expect(openBtn).toBeTruthy();

    await act(async () => {
      openBtn?.click();
    });

    const dialog = container.querySelector('[role="dialog"]');
    expect(dialog).toBeTruthy();

    const steps = Array.from(dialog?.querySelectorAll('ol > li') ?? []).map((li) =>
      li.textContent?.trim(),
    );
    expect(steps).toHaveLength(3);
    expect(steps[0]).toContain('Open this page in Safari');
    expect(steps[0]).toContain('Copy link');
    expect(steps[1]).toContain('Share');
    expect(steps[2]).toContain('Add to Home Screen');

    const copyBtn = Array.from(dialog?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('Copy link'),
    );
    expect(copyBtn).toBeTruthy();

    await act(async () => {
      copyBtn?.click();
    });

    expect(writeText).toHaveBeenCalledWith(window.location.href);
    expect(copyBtn?.textContent).toContain('Copied link');
    expect(useUiStore.getState().toastMessage).toContain('Safari');
  });

  it('shows a fallback toast when clipboard write fails', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {
      throw new Error('Clipboard denied');
    });
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    act(() => {
      root.render(<SettingsInstallSection />);
    });

    const openBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('How to Install'),
    );

    await act(async () => {
      openBtn?.click();
    });

    const copyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Copy link'),
    );

    await act(async () => {
      copyBtn?.click();
    });

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().toastMessage).toContain('Could not copy link');
  });
});
