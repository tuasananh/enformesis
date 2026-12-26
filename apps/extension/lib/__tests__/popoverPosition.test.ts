import { describe, expect, it } from 'vitest';
import { computePopoverPosition, createPopoverAnchor } from '../popoverPosition';

describe('lookup popover positioning', () => {
  it('opens below and left-aligned when there is plenty of space underneath', () => {
    const anchor = createPopoverAnchor(
      { top: 180, bottom: 200, left: 320, width: 60, height: 20 },
      0,
      0,
      { x: 350, y: 190 },
    );

    const pos = computePopoverPosition({
      anchor,
      viewport: { width: 1280, height: 900, scrollX: 0, scrollY: 0 },
      card: { width: 334, height: 280 },
    });

    expect(pos).toEqual({
      placement: 'below',
      top: 208,
      left: 320,
    });
  });

  it('anchors bottom-middle above the cursor when double-clicking too far down', () => {
    const anchor = createPopoverAnchor(
      { top: 760, bottom: 780, left: 580, width: 50, height: 20 },
      0,
      0,
      { x: 605, y: 770 },
    );

    // Loading state: already flips above proactively so it never flashes below
    const loadingPos = computePopoverPosition({
      anchor,
      viewport: { width: 1280, height: 900, scrollX: 0, scrollY: 0 },
      card: { width: 334, height: 110 },
    });
    expect(loadingPos).toEqual({
      placement: 'above',
      top: 642, // 760 - 8 - 110 -> bottom sits at 752 (8px above word)
      left: 438, // 605 - 334 / 2 -> horizontally centered on cursor
    });

    // Loaded state: card grows taller upward while bottom edge stays pinned at 752
    const loadedPos = computePopoverPosition({
      anchor,
      viewport: { width: 1280, height: 900, scrollX: 0, scrollY: 0 },
      card: { width: 334, height: 300 },
      currentPlacement: loadingPos.placement,
      allowFlipToAbove: true,
    });
    expect(loadedPos).toEqual({
      placement: 'above',
      top: 452, // 760 - 8 - 300 -> bottom still at 752
      left: 438,
    });
    expect(loadedPos.top + 300).toBe(752);

    // AI expansion: still pinned at bottom = 752
    const aiPos = computePopoverPosition({
      anchor,
      viewport: { width: 1280, height: 900, scrollX: 0, scrollY: 0 },
      card: { width: 334, height: 480 },
      currentPlacement: loadedPos.placement,
      allowFlipToAbove: false,
    });
    expect(aiPos).toEqual({
      placement: 'above',
      top: 272, // 760 - 8 - 480
      left: 438,
    });
    expect(aiPos.top + 480).toBe(752);
  });

  it('clamps horizontally inside viewport when bottom-middle anchoring near right or left edges', () => {
    const rightAnchor = createPopoverAnchor(
      { top: 820, bottom: 840, left: 880, width: 48, height: 20 },
      0,
      0,
      { x: 904, y: 830 },
    );
    const rightPos = computePopoverPosition({
      anchor: rightAnchor,
      viewport: { width: 1000, height: 900, scrollX: 0, scrollY: 0 },
      card: { width: 334, height: 300 },
    });
    expect(rightPos).toEqual({
      placement: 'above',
      top: 512,
      left: 658, // 1000 - 334 - 8
    });

    const leftAnchor = createPopoverAnchor(
      { top: 820, bottom: 840, left: 20, width: 40, height: 20 },
      0,
      0,
      { x: 40, y: 830 },
    );
    const leftPos = computePopoverPosition({
      anchor: leftAnchor,
      viewport: { width: 1000, height: 900, scrollX: 0, scrollY: 0 },
      card: { width: 334, height: 300 },
    });
    expect(leftPos).toEqual({
      placement: 'above',
      top: 512,
      left: 8,
    });
  });

  it('upgrades from below to above when initial lookup overflows below, then stays anchored on scroll', () => {
    const anchor = createPopoverAnchor(
      { top: 500, bottom: 520, left: 400, width: 60, height: 20 },
      0,
      1200,
    );

    // Space below = 900 - 520 - 8 - 12 = 360 >= 340 -> starts below
    const initial = computePopoverPosition({
      anchor,
      viewport: { width: 1280, height: 900, scrollX: 0, scrollY: 1200 },
      card: { width: 334, height: 110 },
    });
    expect(initial.placement).toBe('below');
    expect(initial.top).toBe(1728); // 1200 + 520 + 8

    // Lookup loads with a tall 400px card (> 360px spaceBelow, spaceAbove = 484px) -> flips above
    const afterLoad = computePopoverPosition({
      anchor,
      viewport: { width: 1280, height: 900, scrollX: 0, scrollY: 1200 },
      card: { width: 334, height: 400 },
      currentPlacement: initial.placement,
      allowFlipToAbove: true,
    });
    expect(afterLoad).toEqual({
      placement: 'above',
      top: 1292, // 1200 + 500 - 8 - 400
      left: 263, // (400 + 30) - 167
    });

    // Once user interacts in 'below' mode, does not jump above; clamps inside viewport instead
    const clampedBelow = computePopoverPosition({
      anchor,
      viewport: { width: 1280, height: 900, scrollX: 0, scrollY: 1200 },
      card: { width: 334, height: 400 },
      currentPlacement: 'below',
      allowFlipToAbove: false,
    });
    expect(clampedBelow.placement).toBe('below');
    expect(clampedBelow.top).toBe(1688); // 1200 + (900 - 12 - 400)
  });

  it('clamps top edge inside viewport when an above-anchored card is taller than space above', () => {
    const anchor = createPopoverAnchor(
      { top: 220, bottom: 240, left: 500, width: 60, height: 20 },
      0,
      0,
      { x: 530, y: 230 },
    );

    const pos = computePopoverPosition({
      anchor,
      viewport: { width: 1000, height: 400, scrollX: 0, scrollY: 0 },
      card: { width: 334, height: 320 },
    });

    expect(pos.placement).toBe('above');
    expect(pos.top).toBe(8);
  });

  it('uses cursor vertical position when falling back to a tall multi-line container rect', () => {
    const anchor = createPopoverAnchor(
      { top: 600, bottom: 760, left: 100, width: 600, height: 160 },
      0,
      0,
      { x: 450, y: 720 },
    );

    expect(anchor.top).toBe(708);
    expect(anchor.bottom).toBe(732);
    expect(anchor.centerX).toBe(450);
  });
});
