import { useState } from "react";
import type { MatrixClient } from "matrix-js-sdk";
import type { Operation } from "../matrix/operationTypes";
import { getRoster, OPERATION_EVENT } from "../matrix/operations";
import {
  assignStations,
  createCircuit,
  type SeatInput,
} from "../matrix/stationSetup";

const field =
  "rounded border border-slate-700 bg-slate-950 p-2 text-sm min-w-0";
const action =
  "rounded bg-slate-700 px-3 py-2 text-sm hover:bg-slate-600 disabled:opacity-40";
export function StationInvites({ client }: { client: MatrixClient }) {
  const [error, setError] = useState(false);
  const [joining, setJoining] = useState(false);
  const invites = client
    .getRooms()
    .filter((room) => room.getMyMembership() === "invite");
  if (!invites.length) return null;
  return (
    <section className="space-y-2 p-3 text-xs text-slate-300">
      <strong>Matrix invitations</strong>
      {invites.map((room) => (
        <div key={room.roomId} className="break-all">
          {room.name} · {room.roomId}
          <button
            className={action}
            disabled={joining}
            onClick={async () => {
              setJoining(true);
              setError(false);
              try {
                await client.joinRoom(room.roomId);
              } catch {
                setError(true);
              } finally {
                setJoining(false);
              }
            }}
          >
            Accept invite
          </button>
        </div>
      ))}
      {error && <p role="alert">Could not join. Check the invitation.</p>}
    </section>
  );
}
export function StationSetup({
  client,
  operation,
}: {
  client: MatrixClient;
  operation: Operation;
}) {
  const me = client.getUserId();
  const op = client.getRoom(operation.id);
  const config = op?.currentState
    .getStateEvents(OPERATION_EVENT as any, "")
    ?.getContent();
  const [org, setOrg] = useState<string>(config?.organizationId ?? "");
  const [command, setCommand] = useState<string>(config?.ordersId ?? "");
  const [name, setName] = useState("");
  const [invite, setInvite] = useState<string[]>([]);
  const [result, setResult] = useState("");
  const [working, setWorking] = useState(false);
  const [rows, setRows] = useState(
    () =>
      new Map(
        getRoster(client, operation.id).entries.map((e) => [
          e.userId,
          {
            userId: e.userId,
            shipId: e.shipId,
            circuitId: e.circuitId,
            orders: e.orders === true,
          } as SeatInput,
        ]),
      ),
  );
  const members = op?.getJoinedMembers().map((m) => m.userId) ?? [];
  function row(userId: string): SeatInput {
    return (
      rows.get(userId) ?? { userId, shipId: "", circuitId: "", orders: false }
    );
  }
  function edit(user: string, patch: Partial<SeatInput>) {
    setRows(new Map(rows).set(user, { ...row(user), ...patch }));
  }
  async function run(work: () => Promise<string>) {
    setWorking(true);
    setResult("");
    try {
      setResult(await work());
    } catch {
      setResult(
        "Setup failed. Check membership, admin rights and circuit IDs before retrying.",
      );
    } finally {
      setWorking(false);
    }
  }
  return (
    <fieldset
      disabled={working}
      className="space-y-3 border-t border-slate-800 pt-4 text-sm text-slate-300"
    >
      <details>
        <summary className="cursor-pointer">Create a private circuit</summary>
        <p className="my-3">
          One person on each crew creates its room. Include only its crew. For
          orders, include only the commander and listeners. You are included
          automatically.
        </p>
        <input
          className={field}
          placeholder="Circuit name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        {members
          .filter((id) => id !== me)
          .map((id) => (
            <label key={id} className="my-2 block">
              <input
                type="checkbox"
                checked={invite.includes(id)}
                onChange={(e) =>
                  setInvite(
                    e.target.checked
                      ? [...invite, id]
                      : invite.filter((i) => i !== id),
                  )
                }
              />{" "}
              {id}
            </label>
          ))}
        <button
          className={action}
          disabled={!name.trim()}
          onClick={() =>
            void run(
              async () =>
                `Send this room ID to the commander: ${await createCircuit(client, name, invite)}`,
            )
          }
        >
          Create & invite
        </button>
      </details>
      {me === operation.commanderId && (
        <details>
          <summary className="cursor-pointer">Assign crew</summary>
          <p className="my-3">
            Choose an organization Space you administer. Assign each ship a
            distinct private room. Blank rows stay on standby. Activation
            replaces the roster and requires fresh keys.
          </p>
          <select
            className={field}
            aria-label="Organization"
            value={org}
            onChange={(e) => setOrg(e.target.value)}
          >
            <option value="">Organization space</option>
            {client
              .getRooms()
              .filter(
                (r) =>
                  r.roomId !== operation.id &&
                  r.isSpaceRoom() &&
                  r.getMyMembership() === "join" &&
                  (r.getMember(me)?.powerLevel ?? 0) >= 100,
              )
              .map((r) => (
                <option key={r.roomId} value={r.roomId}>
                  {r.name} · {r.roomId}
                </option>
              ))}
          </select>
          {members.map((id) => (
            <div key={id} className="my-3">
              <div className="mb-1 break-all">{id}</div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  className={field}
                  placeholder="Ship"
                  aria-label={`Ship for ${id}`}
                  value={row(id).shipId}
                  onChange={(e) => edit(id, { shipId: e.target.value })}
                />
                <input
                  className={field}
                  placeholder="!crew:server"
                  aria-label={`Circuit for ${id}`}
                  value={row(id).circuitId}
                  onChange={(e) => edit(id, { circuitId: e.target.value })}
                />
                {id !== me && (
                  <label>
                    <input
                      type="checkbox"
                      checked={!!row(id).orders}
                      onChange={(e) => edit(id, { orders: e.target.checked })}
                    />{" "}
                    Orders
                  </label>
                )}
              </div>
            </div>
          ))}
          <input
            className={field}
            placeholder="Orders room ID (optional)"
            value={command}
            onChange={(e) => setCommand(e.target.value.trim())}
          />
          <button
            className={action}
            disabled={!org}
            onClick={() =>
              void run(async () => {
                await assignStations(
                  client,
                  operation.id,
                  org,
                  members
                    .map(row)
                    .filter((e) => e.shipId || e.circuitId || e.orders),
                  command,
                );
                return "Roster activated. Check assignment after everyone accepts.";
              })
            }
          >
            Activate roster
          </button>
        </details>
      )}
      {result && (
        <p role="status" className="select-text break-all text-brand-300">
          {result}
        </p>
      )}
    </fieldset>
  );
}
