type PopoverPlacement = 'below' | 'above';

export interface PopoverCursorPoint {
  x: number;
  y: number;
}

export interface PopoverAnchorPoint {
  /** Anchor top edge in document coordinates (viewport + scroll). */
  top: number;
  /** Anchor bottom edge in document coordinates (viewport + scroll). */
  bottom: number;
  /** Anchor left edge in document coordinates (viewport + scroll). */
  left: number;
  /** Anchor horizontal center in document coordinates (cursor.x if provided, else rect center). */
  centerX: number;
}

interface ViewportMetrics {
  width: number;
  height: number;
  scrollX: number;
  scrollY: number;
}

interface CardDimensions {
  width: number;
  height: number;
}

export interface ComputePositionOptions {
  anchor: PopoverAnchorPoint;
  viewport: ViewportMetrics;
  card: CardDimensions;
  /** Existing placement once open; once 'above', stays 'above' to prevent oscillation. */
  currentPlacement?: PopoverPlacement | null;
  /** Allow switching from 'below' to 'above' if content grows past the bottom before user interaction. */
  allowFlipToAbove?: boolean;
}

export interface PopoverPositionResult {
  placement: PopoverPlacement;
  /** Document-relative CSS `top` in px. */
  top: number;
  /** Document-relative CSS `left` in px. */
  left: number;
}

const POPOVER_GAP = 8;
const VIEWPORT_MARGIN = 8;
const BOTTOM_VIEWPORT_MARGIN = 12;
const DEFAULT_CARD_WIDTH = 334;
const PREFERRED_BELOW_CLEARANCE = 340;
const MAX_BELOW_CLEARANCE_RATIO = 0.45;
const MAX_COMPACT_RECT_HEIGHT = 60;
const FALLBACK_CURSOR_HALF_HEIGHT = 12;

export function createPopoverAnchor(
  rect: Pick<DOMRect, 'top' | 'bottom' | 'left' | 'width' | 'height'>,
  scrollX: number,
  scrollY: number,
  cursor?: PopoverCursorPoint,
): PopoverAnchorPoint {
  const isCompactRect = rect.height > 0 && rect.height <= MAX_COMPACT_RECT_HEIGHT;
  const topViewport =
    isCompactRect || !cursor
      ? rect.top
      : Math.max(rect.top, cursor.y - FALLBACK_CURSOR_HALF_HEIGHT);
  const bottomViewport =
    isCompactRect || !cursor
      ? rect.bottom
      : Math.min(rect.bottom, cursor.y + FALLBACK_CURSOR_HALF_HEIGHT);
  const centerXViewport = cursor ? cursor.x : rect.left + rect.width / 2;

  return {
    top: topViewport + scrollY,
    bottom: bottomViewport + scrollY,
    left: rect.left + scrollX,
    centerX: centerXViewport + scrollX,
  };
}

export function computePopoverPosition({
  anchor,
  viewport,
  card,
  currentPlacement = null,
  allowFlipToAbove = true,
}: ComputePositionOptions): PopoverPositionResult {
  const cardWidth = card.width > 0 ? card.width : DEFAULT_CARD_WIDTH;
  const cardHeight = Math.max(0, card.height);

  const anchorTopVp = anchor.top - viewport.scrollY;
  const anchorBottomVp = anchor.bottom - viewport.scrollY;
  const anchorLeftVp = anchor.left - viewport.scrollX;
  const anchorCenterXVp = anchor.centerX - viewport.scrollX;

  const spaceBelow = viewport.height - anchorBottomVp - POPOVER_GAP - BOTTOM_VIEWPORT_MARGIN;
  const spaceAbove = anchorTopVp - POPOVER_GAP - VIEWPORT_MARGIN;

  let placement: PopoverPlacement;
  if (currentPlacement === 'above') {
    placement = 'above';
  } else if (currentPlacement === 'below') {
    placement =
      allowFlipToAbove && cardHeight > spaceBelow && spaceAbove > spaceBelow ? 'above' : 'below';
  } else {
    const minBelowClearance = Math.min(
      PREFERRED_BELOW_CLEARANCE,
      Math.round(viewport.height * MAX_BELOW_CLEARANCE_RATIO),
    );
    const neededBelow = Math.max(cardHeight, minBelowClearance);
    placement = spaceBelow < neededBelow && spaceAbove > spaceBelow ? 'above' : 'below';
  }

  const minLeftVp = VIEWPORT_MARGIN;
  const maxLeftVp = Math.max(minLeftVp, viewport.width - cardWidth - VIEWPORT_MARGIN);
  const rawLeftVp = placement === 'above' ? anchorCenterXVp - cardWidth / 2 : anchorLeftVp;
  const clampedLeftVp = Math.max(minLeftVp, Math.min(rawLeftVp, maxLeftVp));

  let topVp: number;
  if (placement === 'above') {
    // Anchor card bottom edge above the word/cursor so growth expands upward
    const desiredTopVp = anchorTopVp - POPOVER_GAP - cardHeight;
    const maxTopVp = Math.max(
      VIEWPORT_MARGIN,
      viewport.height - cardHeight - BOTTOM_VIEWPORT_MARGIN,
    );
    topVp = Math.max(VIEWPORT_MARGIN, Math.min(desiredTopVp, maxTopVp));
  } else {
    const desiredTopVp = anchorBottomVp + POPOVER_GAP;
    const overflow = desiredTopVp + cardHeight - (viewport.height - BOTTOM_VIEWPORT_MARGIN);
    topVp = overflow > 0 ? Math.max(VIEWPORT_MARGIN, desiredTopVp - overflow) : desiredTopVp;
  }

  return {
    placement,
    top: Math.round(topVp + viewport.scrollY),
    left: Math.round(clampedLeftVp + viewport.scrollX),
  };
}

export interface PopoverPositioner {
  update: (allowFlipToAbove: boolean) => void;
  disconnect: () => void;
}

type PopoverCapableEl = HTMLElement & {
  showPopover?: () => void;
  hidePopover?: () => void;
};

/**
 * Mounts an isolated Shadow DOM popover host using native HTML Top Layer (`popover="manual"`)
 * when supported so host-page transforms, overflow:hidden, and stacking contexts cannot clip it.
 */
export function mountPopoverHost(
  hostId: string,
  cssText: string,
): { host: HTMLDivElement; shadow: ShadowRoot } {
  const fullscreenEl =
    document.fullscreenElement instanceof HTMLElement ? document.fullscreenElement : null;

  const host = document.createElement('div');
  host.id = hostId;
  host.style.position = 'fixed';
  host.style.inset = 'auto';
  host.style.margin = '0';
  host.style.padding = '0';
  host.style.border = '0';
  host.style.background = 'transparent';
  host.style.overflow = 'visible';
  host.style.zIndex = '2147483647';

  const canUseTopLayer =
    fullscreenEl === null && typeof (host as PopoverCapableEl).showPopover === 'function';
  if (canUseTopLayer) {
    host.setAttribute('popover', 'manual');
  }

  const shadow = host.attachShadow({ mode: 'open' });
  const styleEl = document.createElement('style');
  styleEl.textContent = cssText;
  shadow.appendChild(styleEl);

  (fullscreenEl ?? document.body).appendChild(host);
  if (canUseTopLayer) {
    try {
      (host as PopoverCapableEl).showPopover?.();
    } catch {
      // Fallback gracefully to fixed z-index positioning if showPopover throws
    }
  }
  return { host, shadow };
}

export function unmountPopoverHost(hostId: string): void {
  const host = document.getElementById(hostId) as PopoverCapableEl | null;
  if (!host) return;
  try {
    host.hidePopover?.();
  } catch {
    // Ignore if not open in Top Layer
  }
  host.remove();
}

export function createPopoverPositioner(
  host: HTMLElement,
  card: HTMLElement,
  rect: DOMRect,
  cursor?: PopoverCursorPoint,
  fixed = false,
): PopoverPositioner {
  const anchor = createPopoverAnchor(
    rect,
    fixed ? 0 : window.scrollX,
    fixed ? 0 : window.scrollY,
    cursor,
  );
  let placement: PopoverPlacement | null = null;
  let lastAllowFlip = true;
  let disconnected = false;

  const update = (allowFlipToAbove: boolean) => {
    if (disconnected) return;
    lastAllowFlip = allowFlipToAbove;
    const cardRect = card.getBoundingClientRect();
    if (cardRect.width === 0 && cardRect.height === 0 && card.hidden) return;
    const next = computePopoverPosition({
      anchor,
      viewport: {
        width: document.documentElement.clientWidth || window.innerWidth,
        height: window.innerHeight,
        scrollX: fixed ? 0 : window.scrollX,
        scrollY: fixed ? 0 : window.scrollY,
      },
      card: {
        width: cardRect.width,
        height: cardRect.height,
      },
      currentPlacement: placement,
      allowFlipToAbove,
    });
    placement = next.placement;
    host.dataset.placement = next.placement;
    card.dataset.placement = next.placement;
    host.style.top = `${next.top}px`;
    host.style.left = `${next.left}px`;
  };

  const resizeObserver =
    typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => update(lastAllowFlip)) : null;
  resizeObserver?.observe(card);

  return {
    update,
    disconnect: () => {
      disconnected = true;
      resizeObserver?.disconnect();
    },
  };
}
