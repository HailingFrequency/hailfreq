import type { OperationSession } from "./OperationSession";
import type { RadioFrame } from "../../shared/radioHud";

export function radioFrame(session: OperationSession): RadioFrame {
  const routes = session.plan.routes;
  const target = routes.find((r) => r.publish && r.net === session.tx);
  let status: RadioFrame["status"] = !session.mic
    ? "MIC OFF"
    : session.muted
      ? "MUTED"
      : "READY";
  if (status === "READY" && target) {
    const label = target.kind === "orders" ? "ORDERS" : "CREW";
    status = `${session.published ? "TX" : "KEYING"} ${label}`;
  }
  // PTT publishes a new track for each hold. RX denotes a live attached
  // transmission, not voice detection or proof of the speaker's identity.
  function reception(kind: "crew" | "orders") {
    const route = routes.find((r) => r.kind === kind);
    if (!route) return "";
    const senders = new Set(
      session.receiving
        .filter(
          (r) => r.net === route.net && route.receiveFrom.includes(r.from),
        )
        .map((r) => r.from),
    );
    const first = senders.values().next().value;
    if (!first) return "";
    const name =
      first
        .split(":")[0]
        .replace(/^@/, "")
        .replace(/[^a-zA-Z0-9._=+-]/g, "_")
        .slice(0, 16) || "unknown";
    return (
      name + (senders.size > 1 ? ` +${Math.min(999, senders.size - 1)}` : "")
    );
  }
  const orders = routes.find((r) => r.kind === "orders");
  return {
    status,
    crew: reception("crew"),
    orders: orders?.publish
      ? false
      : session.monitoring
        ? reception("orders")
        : null,
  };
}
