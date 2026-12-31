import { useState, useRef, useLayoutEffect, type ReactNode } from "react";
import type { Operation } from "../matrix/operationTypes";
import { sortOperationsForSelector } from "./sidebarModeHelpers";
import "./operationsNav.css";
const shapes = {
  chevron: "m6 9 6 6 6-6",
  details: "M3 4h18v16H3zM15 4v16",
  mic: "M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v4M9 22h6",
  muted: "M9 5a3 3 0 0 1 6 0v5M9 9v3a3 3 0 0 0 5 2M5 11a7 7 0 0 0 12 5M19 12v-1M12 18v4M9 22h6M3 3l18 18",
  phones: "M3 16v-4a9 9 0 0 1 18 0v4M3 14h4v7H5a2 2 0 0 1-2-2zM21 14h-4v7h2a2 2 0 0 0 2-2z",
  leave: "M2 13q10-10 20 0v3l-5 1-1-4q-4-2-8 0l-1 4-5-1z",
  gear: "M10 2h4l.6 2.7 2 .9L19 4l2 3.6-1.9 2 .2 2.3L22 13l-1 4-3-.1-1.6 1.6.1 2.3-4.5 1.1-1.2-2.5-2.4-.6-2.1 1.4-3-3.2 1.4-2.4-.5-2.2L2 11l1-4 2.7.1L7.5 5l.2-2zM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0",
  home: "M3 10 12 3 21 10V21H15V14H9V21H3Z",
  calendar: "M4 5H20V21H4ZM8 3V7M16 3V7M4 10H20M8 14H10M14 14H16M8 17H10",
  hangar: "M3 21V9L12 3 21 9V21M7 21V12H17V21M7 16H17M7 19H17",
  org: "M14 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M3 21v-2a6 5 0 0 1 6-5h2a6 5 0 0 1 6 5v2M17 5q6 3 0 6m1 4q4 1 3 6",
  event: "M5 3V21M5 5Q9 2 13 5T21 5V15Q17 18 13 15T5 15",
  plus: "M5 12H19M12 5V19",
  menu: "M3 6H21M3 12H21M3 18H21",
  roll: "M4 5H6M10 5H20M4 12H6M10 12H20M4 19H6M10 19H20",
  fleet: "M12 3 16 11H8ZM6 13 10 21H2ZM18 13 22 21H14Z",
  radio:
    "M4 5A11 11 0 0 0 4 19M20 5A11 11 0 0 1 20 19M8 8Q5 12 8 16M16 8Q19 12 16 16M14 12A2 2 0 1 1 10 12 2 2 0 1 1 14 12M12 14V21",
  brief: "M8 5H4V21H20V5H16M8 3H16V7H8ZM8 12H16M8 16H13",
};
export function OpsIcon({ name }: { name: keyof typeof shapes }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d={shapes[name]} />
    </svg>
  );
}
export function FrequencyBrand() {
  return (
    <div className="ops-brand">
      <svg
        width="36"
        height="30"
        viewBox="0 0 36 30"
        stroke="currentColor"
        strokeWidth="2.8"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <path d="M2 12v6 M7 7v16 M12 3v24 M12 15h12 M18 9v12 M24 3v24 M29 7v16 M34 12v6" />
      </svg>
      <span>Hailing Frequency</span>
    </div>
  );
}
export function OperationsNav({
  operations,
  selected,
  onOpen,
  calendar,
  hangar,
  organizations,
  create,
  lounge,
  children,
}: {
  operations: Operation[];
  selected: string | null;
  onOpen: (id: string) => void;
  calendar: () => void;
  hangar: () => void;
  organizations?: () => void;
  create?: () => void;
  lounge?: () => void;
  children?: ReactNode;
}) {
  const [open, toggle] = useState(false),
    [pending, setPending] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const requested = useRef<HTMLButtonElement | null>(null);
  const stay = useRef<HTMLButtonElement>(null);
  const target = operations.find((o) => o.id === pending && o.id !== selected);
  useLayoutEffect(() => {
    if (target) stay.current?.focus();
  }, [target?.id]);
  const active = operations.find((o) => o.id === selected);
  const names = new Set<string>(),
    duplicate = new Set<string>();
  for (const op of operations) {
    if (names.has(op.name)) duplicate.add(op.name);
    names.add(op.name);
  }
  function close() {
    setPending(undefined);
    toggle(false);
    if (open) trigger.current?.focus();
  }
  function go(action: () => void) {
    close();
    action();
  }
  return (
    <div
      className="ops-rail"
      data-open={open}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.preventDefault();
          close();
        }
      }}
    >
      <button
        ref={trigger}
        className="ops-trigger"
        aria-label={open ? "Close operations menu" : "Open operations menu"}
        aria-expanded={open}
        onClick={() => {
          if (open) close();
          else {
            toggle(true);
            requestAnimationFrame(() => first.current?.focus());
          }
        }}
      >
        <OpsIcon name="menu" />
        <span>{open ? "Close menu" : "Operations"}</span>
        <bdi>{active?.name}</bdi>
      </button>
      <aside aria-label="Operations navigation" className="ops-nav">
        <div className="ops-label">
          <OpsIcon name="fleet" />
          Operations
        </div>
        <div className="ops-tools">
          <button ref={first} onClick={() => go(calendar)}>
            <OpsIcon name="calendar" />
            Operations calendar
          </button>
          {organizations && (
            <button onClick={() => go(organizations)}>
              <OpsIcon name="org" />
              Fleet organizations
            </button>
          )}
          <button onClick={() => go(hangar)}>
            <OpsIcon name="hangar" />
            My hangar
          </button>
        </div>
        <div className="ops-overline">
          Events{" "}
          {create && (
            <button
              title="New Operation"
              aria-label="New Operation"
              onClick={() => go(create)}
            >
              <OpsIcon name="plus" />
            </button>
          )}
        </div>
        <div className="ops-list">
          {sortOperationsForSelector(operations).map((op) => (
            <button
              key={op.id}
              title={op.name}
              aria-current={selected === op.id ? "page" : undefined}
              onClick={(e) => {
                if (selected && op.id !== selected) {
                  requested.current = e.currentTarget;
                  setPending(op.id);
                  if (target?.id === op.id) stay.current?.focus();
                } else go(() => onOpen(op.id));
              }}
            >
              <OpsIcon name="event" />
              <span>
                <bdi>{op.name}</bdi>
                {duplicate.has(op.name) && (
                  <small>
                    <bdi>{op.id}</bdi>
                  </small>
                )}
              </span>
              <i data-state={op.state} aria-hidden="true" title={op.state} />
              <span className="sr-only">{op.state}</span>
            </button>
          ))}
        </div>
        {target && (
          <div
            className="ops-confirm"
            role="group"
            aria-label={`Switch to ${target.name}?`}
          >
            <strong>
              Open <bdi>{target.name}</bdi>?
            </strong>
            {duplicate.has(target.name) && (
              <p>
                <bdi>{target.id}</bdi>
              </p>
            )}
            <p>
              Switching leaves the current station and discards unsaved fleet
              edits.
            </p>
            <button onClick={() => go(() => onOpen(target.id))}>
              Switch operation
            </button>
            <button
              ref={stay}
              onClick={() => {
                setPending(undefined);
                requested.current?.focus();
              }}
            >
              Stay here
            </button>
          </div>
        )}
        {children}
        {lounge && (
          <button
            className="ops-home"
            title="Lounge"
            onClick={() => go(lounge)}
          >
            <OpsIcon name="home" />
            Return to Lounge
          </button>
        )}
      </aside>
    </div>
  );
}
