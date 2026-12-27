import { useEffect, useState } from "react";
import { registration, type RegistrationServer } from "../matrix/registration";

// Remember only positive discovery for this session, never a user's grants.
const policyUrls = new WeakMap<RegistrationServer, string>();

async function creationAccess(server: RegistrationServer, signal: AbortSignal) {
  const { url } = server;
  if (policyUrls.get(server) !== url) {
    // A missing endpoint may fail CORS without exposing a 404. Only this
    // public probe is optional; never change the homeserver URL to retry it.
    const info = await registration({ url }, { action: "info" }, signal).catch(
      () => undefined,
    );
    signal.throwIfAborted();
    if (server.url !== url) throw Error("Server changed during discovery.");
    if (info?.creationPolicy === true) policyUrls.set(server, url);
    // Another dialog may have discovered support while this probe was pending.
    if (policyUrls.get(server) !== url) return;
  }
  return registration(server, { action: "creationAccess" }, signal);
}

// Every creation entry point uses the same dialogs. Check on each open;
// final authority always stays with Synapse at the time of the write.
export function useCreationAccess(
  server: RegistrationServer | undefined,
  open: boolean,
  kind: "missions" | "organizations",
) {
  const [decision, setDecision] = useState<{
    server: RegistrationServer;
    reason: string;
  }>();
  useEffect(() => {
    if (!open || !server) {
      setDecision(undefined);
      return;
    }
    const ctl = new AbortController();
    function done(reason: string) {
      if (!ctl.signal.aborted && server) setDecision({ server, reason });
    }
    void creationAccess(server, ctl.signal)
      .then((access) => {
        if (!access) done("");
        else if (!access.initialized)
          done("A server administrator must set up Community roles first.");
        else
          done(
            access[kind]
              ? ""
              : `Your role does not allow you to create ${kind}.`,
          );
      })
      .catch(() => {
        done("Could not verify your role. Close and reopen to retry.");
      });
    return () => ctl.abort();
  }, [open, server, kind]);
  if (!server) return "";
  return decision?.server === server ? decision.reason : "Checking your role…";
}
