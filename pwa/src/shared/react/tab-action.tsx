import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

// The page owns its action and capabilities. The bottom bar owns its space.
// A separate host per root keeps a swipe's borrowed list out of the live bar.
const Target = createContext<HTMLDivElement | null | undefined>(undefined);
const BindTarget = createContext<((node: HTMLDivElement | null) => void) | undefined>(undefined);

export function TabActionProvider({ children }: { children: ReactNode }) {
  const [target, bind] = useState<HTMLDivElement | null>(null);
  return <BindTarget.Provider value={bind}>
    <Target.Provider value={target}>{children}</Target.Provider>
  </BindTarget.Provider>;
}

export function TabActionSlot() {
  const bind = useContext(BindTarget);
  return bind ? <div className="tab-bar-action" ref={bind} /> : null;
}

export function TabAction({ children }: { children: ReactNode }) {
  const target = useContext(Target);
  if (target === undefined) return children;
  return target ? createPortal(children, target) : null;
}
