// R228: keys of the screens, outside React so that they are tested without a DOM.

/** What a keyboard event says about input composition (a KeyboardEvent is one). */
export interface ComposingKey {
  isComposing?: boolean;
  keyCode?: number;
}

/**
 * R228: true for a key that comes while an input method composes text (Korean among them). Such a key belongs to the
 * composition: an Escape that cancels a syllable must not also close a confirm. Some browsers mark it only by keyCode 229.
 */
export function isComposingKey(e: ComposingKey): boolean {
  return e.isComposing === true || e.keyCode === 229;
}
