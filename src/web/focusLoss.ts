// WCAG 2.4.3: whether a change of a screen took the focus with it. Shared by the screens that move the focus to an element
// that stays when a control goes (the session list's start confirm, the progress screen).

/** The focus fell out of everything: the control that had it was taken away. */
export const focusFell = (): boolean => {
  const active = document.activeElement;
  return active === null || active === document.body || !active.isConnected;
};
