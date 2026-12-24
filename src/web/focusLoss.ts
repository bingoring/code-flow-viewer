// WCAG 2.4.3: whether a change of a screen took the focus with it. Shared by the screens that move the focus to an element
// that stays when a control goes (the session list's start confirm, the progress screen).

/** R173: a page that is drawn whole at once gives the focus to its h1 as it comes (the `ref` of that h1). */
export const focusOnArrival = (h1: { focus(): void } | null): void => h1?.focus();

/** The focus fell out of everything: the control that had it was taken away. */
export const focusFell = (): boolean => {
  const active = document.activeElement;
  return active === null || active === document.body || !active.isConnected;
};
