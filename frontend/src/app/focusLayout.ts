import { createContext, useContext, useEffect } from "react";
import { usePageActive } from "./drafts/context";

/** A page that needs the whole window (an open support ticket) asks the layout to fold the
 * main menu to icons for as long as it is on screen. The person's saved menu choice is kept:
 * the menu comes back when the page leaves focus. */
export const FocusLayoutContext = createContext<(on: boolean) => void>(() => {});

export function useFocusLayout(on: boolean) {
  const set = useContext(FocusLayoutContext);
  // A page minimised to the drafts tray gives the window back.
  const active = usePageActive();
  useEffect(() => {
    if (!active) return;
    set(on);
    return () => set(false);
  }, [on, set, active]);
}
