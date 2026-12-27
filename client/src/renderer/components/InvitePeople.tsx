import { useEffect, useState } from "react";
import type { MatrixClient, Room } from "matrix-js-sdk";
import { searchUsers } from "../matrix/userSearch";
import {
  joinedPeople,
  knownPeople,
  localAccount,
  filterPeople,
  type Person,
} from "../matrix/invitePeople";
import { reviewMember } from "../matrix/fleetOrganizations";

function useDirectory(client: MatrixClient, term: string) {
  const [result, setResult] = useState<{
    term: string;
    people: Person[];
    error?: boolean;
  }>();
  useEffect(() => {
    if (!term) return;
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const people = await searchUsers(client, term);
        if (alive) setResult({ term, people });
      } catch {
        if (alive) setResult({ term, people: [], error: true });
      }
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [client, term]);
  return term && result?.term === term ? result : undefined;
}

// Group-only filtering never sends a term to the server or merges outsiders.
export function useInvitePeople(
  client: MatrixClient,
  query: string,
  source?: string,
  room?: Room,
) {
  const term = query.trim();
  const result = useDirectory(client, source ? "" : term);
  const contacts = source
    ? room
      ? joinedPeople(room)
      : []
    : knownPeople(client);
  const people = filterPeople(
    [...contacts, ...(result?.people ?? [])],
    term,
    client.getUserId(),
  );
  return {
    people,
    searching: !!term && !source && !result,
    error: result?.error,
  };
}
export function Player({ person }: { person: Person }) {
  return (
    <span className="min-w-0 break-all">
      <bdi className="block font-semibold text-slate-100">
        {person.displayName}
      </bdi>
      <bdi className="block select-text text-xs text-slate-400">
        {person.userId}
      </bdi>
    </span>
  );
}
export function OrganizationPeople({
  client,
  room,
  pick,
}: {
  client: MatrixClient;
  room: Room;
  pick: (person: Person, unlisted: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const { people, searching, error } = useInvitePeople(client, query);
  const matches = people.filter(
    (p) =>
      localAccount(client, p.userId) === p.userId &&
      !["invite", "join"].includes(room.getMember(p.userId)?.membership ?? ""),
  );
  const exact = localAccount(client, query);
  const direct =
    exact &&
    reviewMember(client, room.roomId, exact) &&
    !matches.some((p) => p.userId === exact)
      ? exact
      : undefined;
  const username = direct?.slice(1).split(":")[0];
  return (
    <section className="space-y-2" aria-label="Invite to organization">
      <label className="block font-medium">
        Invite people to <bdi className="break-all">{room.name}</bdi>
        <input
          type="search"
          aria-label="Find people"
          placeholder="Filter by name or search this server…"
          value={query}
          maxLength={255}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="none"
          className="mt-2 block w-full rounded-md border border-slate-600 bg-slate-950 px-3 py-2 text-sm"
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      {matches.length > 0 && (
        <ul className="max-h-48 divide-y divide-slate-800 overflow-y-auto rounded-lg bg-slate-900">
          {matches.map((p) => (
            <li
              key={p.userId}
              className="flex items-center justify-between gap-2 p-3"
            >
              <Player person={p} />
              <button
                aria-label={`Invite ${p.userId}`}
                className="rounded-md bg-cyan-300 px-3 py-2 font-semibold text-slate-950 disabled:bg-slate-700"
                disabled={!reviewMember(client, room.roomId, p.userId)}
                onClick={() => pick(p, false)}
              >
                Invite
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-slate-300" role="status">
        {searching
          ? "Searching the server…"
          : error
            ? "Server search failed. Showing known players only."
            : !query.trim()
              ? matches.length
                ? "People from your rooms. Type a name to search this server too."
                : "No new contacts yet. Search by name or enter their username on this server."
              : matches.length
                ? "Check the account under each name before inviting."
                : exact && room.getMember(exact)?.membership === "join"
                  ? "Already joined."
                  : exact && room.getMember(exact)?.membership === "invite"
                    ? "Invitation already pending."
                    : "No matching players to invite. Some servers only show people you already know."}
      </p>
      {direct && username && !searching && (
        <details
          open={!matches.length}
          key={direct}
          className="break-all text-sm text-slate-300"
        >
          <summary className="cursor-pointer">
            Know their exact username?
          </summary>
          <p className="my-2 text-xs">
            Only use this if their login on {client.getDomain()} is exactly{" "}
            <bdi>{username}</bdi>. This is not a verified search result.
          </p>
          <button
            className="w-full break-all rounded-md border border-slate-600 px-3 py-2 text-cyan-300"
            onClick={() =>
              pick({ userId: direct, displayName: username }, true)
            }
          >
            Review username {username}
          </button>
        </details>
      )}
    </section>
  );
}
