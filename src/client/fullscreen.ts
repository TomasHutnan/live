// The Fullscreen API, with the prefixed form older iPadOS Safari still needs.
// iPhone Safari has neither, so callers hide their button when it's unsupported.

interface Prefixed {
  webkitFullscreenEnabled?: boolean;
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}
interface PrefixedElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

const doc = document as Document & Prefixed;

export const fullscreen = {
  supported: !!(document.fullscreenEnabled || doc.webkitFullscreenEnabled),

  active(): boolean {
    return !!(document.fullscreenElement ?? doc.webkitFullscreenElement);
  },

  async enter(element: Element): Promise<void> {
    if (element.requestFullscreen) await element.requestFullscreen();
    else await (element as Element & PrefixedElement).webkitRequestFullscreen?.();
  },

  async exit(): Promise<void> {
    if (document.exitFullscreen) await document.exitFullscreen();
    else await doc.webkitExitFullscreen?.();
  },
};
