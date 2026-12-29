import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SuggestResponse } from '@enformesis/shared';
import { TermAutocompleteInput } from '../components/TermAutocompleteInput';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const proto = Object.getPrototypeOf(input) as HTMLInputElement;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('TermAutocompleteInput', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('debounces suggest queries and supports ArrowDown + Enter keyboard selection', async () => {
    const payload: SuggestResponse = {
      query: 'ex',
      suggestions: [
        {
          term: 'exacerbate',
          pos: 'verb',
          ipa: '/ɪɡˈzæs.ə.beɪt/',
          vi_preview: 'làm trầm trọng thêm',
          match_type: 'headword',
        },
        {
          term: 'exhibition',
          pos: 'noun',
          ipa: '/ˌek.sɪˈbɪʃ.ən/',
          vi_preview: 'triển lãm',
          match_type: 'headword',
        },
      ],
    };

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const onSelect = vi.fn<(term: string) => void>();

    function Harness() {
      const [val, setVal] = useState('');
      return (
        <TermAutocompleteInput
          value={val}
          onChange={setVal}
          onSelectSuggestion={(term) => {
            setVal(term);
            onSelect(term);
          }}
        />
      );
    }

    act(() => {
      root.render(<Harness />);
    });

    const input = container.querySelector('input') as HTMLInputElement;
    expect(input).not.toBeNull();

    act(() => {
      setNativeInputValue(input, 'e');
    });
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    // Single-character queries must not hit the network
    expect(fetchMock).not.toHaveBeenCalled();

    act(() => {
      setNativeInputValue(input, 'ex');
    });
    await act(async () => {
      vi.advanceTimersByTime(220);
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const options = container.querySelectorAll('[role="option"]');
    expect(options).toHaveLength(2);

    // ArrowDown twice -> selects "exhibition", then Enter commits selection
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    expect(onSelect).toHaveBeenCalledWith('exhibition');
    expect(container.querySelector('[role="listbox"]')).toBeNull();
  });

  it('closes the suggestion dropdown on Escape', async () => {
    const payload: SuggestResponse = {
      query: 'mi',
      suggestions: [
        {
          term: 'mitigate',
          pos: 'verb',
          ipa: '',
          vi_preview: 'giảm nhẹ',
          match_type: 'headword',
        },
      ],
    };
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    function Harness() {
      const [val, setVal] = useState('');
      return <TermAutocompleteInput value={val} onChange={setVal} onSelectSuggestion={() => {}} />;
    }

    act(() => {
      root.render(<Harness />);
    });

    const input = container.querySelector('input') as HTMLInputElement;
    act(() => {
      setNativeInputValue(input, 'mi');
    });
    await act(async () => {
      vi.advanceTimersByTime(220);
      await Promise.resolve();
    });

    expect(container.querySelector('[role="listbox"]')).not.toBeNull();

    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    expect(container.querySelector('[role="listbox"]')).toBeNull();
  });

  it('shows VI -> EN badge and highlights Vietnamese meaning even when showVietnamese is false', async () => {
    const payload: SuggestResponse = {
      query: 'ben vung',
      suggestions: [
        {
          term: 'sustainable',
          pos: 'adjective',
          ipa: '/səˈsteɪ.nə.bəl/',
          vi_preview: 'bền vững, có thể duy trì lâu dài',
          match_type: 'vi_meaning',
        },
      ],
    };
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    function Harness() {
      const [val, setVal] = useState('');
      return (
        <TermAutocompleteInput
          value={val}
          showVietnamese={false}
          onChange={setVal}
          onSelectSuggestion={() => {}}
        />
      );
    }

    act(() => {
      root.render(<Harness />);
    });

    const input = container.querySelector('input') as HTMLInputElement;
    act(() => {
      setNativeInputValue(input, 'ben vung');
    });
    await act(async () => {
      vi.advanceTimersByTime(220);
      await Promise.resolve();
    });

    const option = container.querySelector('[role="option"]');
    expect(option?.textContent).toContain('VI → EN');
    expect(option?.textContent).toContain('sustainable');
    const highlighted = Array.from(option?.querySelectorAll('strong') ?? []).map(
      (el) => el.textContent,
    );
    expect(highlighted).toEqual(['bền', 'vững']);
  });
});
