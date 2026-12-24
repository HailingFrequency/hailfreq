import { useState } from "react";
import type { MatrixClient, Room } from "matrix-js-sdk";
import type { Operation } from "../matrix/operationTypes";
import { getRoster, OPERATION_EVENT } from "../matrix/operations";
import {
  assignStations,
  circuitAudiences,
  createCircuit,
  matchesCircuit,
  remoteCrewFills,
  StationSetupError,
  type SeatInput,
} from "../matrix/stationSetup";

const field =
  "rounded border border-slate-700 bg-slate-950 p-2 text-sm min-w-0";
const action =
  "rounded bg-slate-700 px-3 py-2 text-sm hover:bg-slate-600 disabled:opacity-40";

function CircuitPicker({
  kind,
  audience,
  rooms,
  value,
  choose,
}: {
  kind: "crew" | "orders";
  audience: string[];
  rooms: Room[];
  value: string;
  choose: (id: string) => void;
}) {
  const choices = rooms.filter((room) => matchesCircuit(room, audience));
  const selected = choices.some((r) => r.roomId === value);
  return (
    <div className="my-3 space-y-1 break-all">
      <p>
        {kind === "crew" ? "Crew" : "Orders"} · {audience.join(", ")}
      </p>
      {value && !selected && (
        <p className="text-xs text-amber-300">
          This {kind} room ID does not match an available private circuit.
        </p>
      )}
      {kind === "crew" && choices.length > 0 && (
        <p className="text-xs text-slate-400">
          Choose a room to update everyone on this ship.
        </p>
      )}
      {choices.length ? (
        <select
          className={`${field} w-full`}
          aria-label={`Choose ${kind} room`}
          value={selected ? value : ""}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">Choose {kind} room</option>
          {choices.map((room) => (
            <option key={room.roomId} value={room.roomId}>
              {room.name} · {room.roomId}
            </option>
          ))}
        </select>
      ) : (
        <p className="text-xs text-amber-300">
          No matching {kind} room. Create a separate private circuit for exactly
          these people and have everyone accept their invites.
        </p>
      )}
    </div>
  );
}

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
            shipId: typeof e.shipId === "string" ? e.shipId : "",
            circuitId: typeof e.circuitId === "string" ? e.circuitId : "",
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
  function applyCircuit(users: string[], circuitId: string) {
    const next = new Map(rows);
    for (const id of users) next.set(id, { ...row(id), circuitId });
    setRows(next);
  }
  const seats = members.map(row);
  const { own, crew, orders } = circuitAudiences(seats, operation.commanderId);
  const crewIds = new Set(seats.map((seat) => seat.circuitId));
  const sharedRoom = crew.every((id) => row(id).circuitId === own?.circuitId);
  const rooms = me === operation.commanderId ? client.getRooms() : [];
  async function run(work: () => Promise<string>) {
    setWorking(true);
    setResult("");
    try {
      setResult(await work());
    } catch (error) {
      setResult(
        error instanceof StationSetupError
          ? error.message
          : "Setup failed. Check membership, admin rights and circuit IDs before retrying.",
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
            Choose an organization Space you administer. Enter the same ship
            name for everyone aboard, including yourself. Check Orders for
            listeners only. Blank rows stay on standby.
          </p>
          <p className="my-3">
            Choose your crew and orders rooms below the roster. Only joined,
            encrypted rooms with the exact audience appear. Verify the full ID,
            not just the name. For other ships, paste the room ID from each crew
            lead. The server checks those rooms when operators check assignment.
          </p>
          <select
            className={field}
            aria-label="Organization"
            value={org}
            onChange={(e) => setOrg(e.target.value)}
          >
            <option value="">Organization space</option>
            {rooms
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
          {remoteCrewFills(seats, row(me).shipId).map(({ ship, id, empty }) => (
            <button
              key={ship}
              className={`${action} my-2 block break-all`}
              onClick={() => applyCircuit(empty, id)}
            >
              Use {id} for remaining {ship} crew
            </button>
          ))}
          {crew.length > 0 && (
            <CircuitPicker
              kind="crew"
              audience={crew}
              rooms={rooms.filter(
                (room) => !orders.length || room.roomId !== command,
              )}
              value={sharedRoom && own ? own.circuitId : ""}
              choose={(id) => applyCircuit(crew, id)}
            />
          )}
          {orders.length > 0 && (
            <CircuitPicker
              kind="orders"
              audience={orders}
              rooms={rooms.filter((room) => !crewIds.has(room.roomId))}
              value={command}
              choose={setCommand}
            />
          )}
          <input
            className={field}
            placeholder="Orders room ID (optional)"
            value={command}
            onChange={(e) => setCommand(e.target.value.trim())}
          />
          <p className="my-3">
            Activation replaces the roster and requires fresh keys.
          </p>
          <button
            className={action}
            disabled={!org}
            onClick={() =>
              void run(async () => {
                await assignStations(
                  client,
                  operation.id,
                  org,
                  seats.filter((e) => e.shipId || e.circuitId || e.orders),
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
