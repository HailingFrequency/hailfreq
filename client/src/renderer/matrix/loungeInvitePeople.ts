import type { MatrixClient } from "matrix-js-sdk";
import type { ServerRoster } from "./communityRoles";
import { filterPeople, knownPeople, localAccount } from "./invitePeople";
import { inviteIdentity } from "./loungeSetup";
import { registration } from "./registration";

// Fetch once per dialog, never transmit the filter or the manual username.
export async function loadLoungeRoster(client: MatrixClient, signal: AbortSignal) {
  const identity = inviteIdentity(client);
  try {
    const roster = await registration(
      { url: client.getHomeserverUrl(), token: () => client.getAccessToken() },
      { action: "serverRoster" },
      signal,
    );
    if (!signal.aborted && identity === inviteIdentity(client) &&
        roster.actor === client.getUserId() && roster.scope !== "self")
      return roster;
  } catch {
    // Older bridges and restricted accounts can still use shared rooms.
  }
}

export function loungePeople(client: MatrixClient, query: string, roster?: ServerRoster) {
  const people = roster && roster.actor === client.getUserId() && roster.scope !== "self"
    ? roster.members.map(m => ({ userId: m.account, displayName: m.display }))
    : knownPeople(client);
  return filterPeople(people, query, client.getUserId()).filter(
    person => localAccount(client, person.userId) === person.userId,
  );
}
