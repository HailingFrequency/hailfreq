import { useEffect, useMemo, useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import type { ServerRoster } from "../matrix/communityRoles";
import { localAccount } from "../matrix/invitePeople";
import { loadLoungeRoster, loungePeople } from "../matrix/loungeInvitePeople";
import { Input } from "./Input";
import { Button } from "./Button";

export function LoungeInvitePicker({ client, user, change, disabled }: {
  client: MatrixClient;
  user: string;
  change: (value: string) => void;
  disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const [roster, setRoster] = useState<ServerRoster | null>();
  useEffect(() => {
    const ctl = new AbortController();
    void loadLoungeRoster(client, ctl.signal).then(list => {
      if (!ctl.signal.aborted) setRoster(list ?? null);
    });
    return () => ctl.abort();
  }, [client]);
  const people = useMemo(
    () => loungePeople(client, query, roster ?? undefined),
    [client, query, roster],
  );
  const id = localAccount(client, user);
  const selected = id && people.find(person => person.userId === id);
  return (
    <section aria-label="Choose a member" className="space-y-2">
      {!user && (
        <>
          <Input
            type="search"
            label="Find people"
            data-initial=""
            placeholder="Filter by name or account ID"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
          <p>{roster?.scope === "server" ? "Server members"
            : roster ? "Community members"
            : roster === null ? "People in your joined rooms"
            : "Checking server members…"}</p>
          <ul aria-label="Invite candidates" className="max-h-36 overflow-y-auto space-y-1">
            {people.map(({ userId, displayName }) => (
              <li key={userId}>
                <button
                  className="w-full rounded px-3 py-1 text-left bg-[var(--skin-field,#17283e)] hover:bg-[var(--skin-soft,#133748)]"
                  aria-label={`Select ${userId}`}
                  onClick={() => change(userId)}
                >
                  <strong><bdi>{displayName}</bdi></strong>
                  <bdi className="block text-xs">{userId}</bdi>
                </button>
              </li>
            ))}
          </ul>
          {roster !== undefined && !people.length && (
            <p>No matches. You can enter a local username below.</p>
          )}
        </>
      )}
      <Input
        label="Username"
        placeholder={`username on ${client.getDomain()}`}
        autoComplete="off"
        spellCheck={false}
        value={user}
        onChange={e => { setQuery(""); change(e.target.value); }}
        disabled={disabled}
      />
      {id && (selected ? (
        <p><strong><bdi>{selected.displayName}</bdi></strong> · <bdi>{id}</bdi></p>
      ) : (
        <p>Unverified username. Check <bdi>{id}</bdi> with the player.</p>
      ))}
      {user && !disabled && (
        <Button variant="ghost" onClick={() => { setQuery(""); change(""); }}>
          Clear selection
        </Button>
      )}
    </section>
  );
}
