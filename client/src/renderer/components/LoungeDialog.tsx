import { useLayoutEffect, useRef, type ReactNode } from "react";
import "./loungeGuide.css";
export function LoungeDialog({
  title,
  kicker = "LOUNGE",
  close,
  busy,
  children,
}: {
  title: string;
  kicker?: string;
  close: () => void;
  busy?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = ref.current!;
    d.showModal();
    d.querySelector<HTMLElement>("[data-initial]")?.focus();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className="lg-dialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="lg-kicker">{kicker}</div>
      <h2>{title}</h2>
      {children}
    </dialog>
  );
}