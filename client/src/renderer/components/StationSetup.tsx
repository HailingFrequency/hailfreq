import { isDirectRoom } from "../matrix/directMessages";
import { useState } from "react";
import { UnitLeads } from "./UnitLeads";
import { FleetPreflight } from "./FleetPreflight";
import { FleetBoard } from "./FleetBoard";
import { assignStandby, moveSeat, type PickedSeat } from "../matrix/fleetDraft";
import { joinedPeople } from "../matrix/invitePeople";
import type { RollCall } from "../matrix/rollCall";
import type { MatrixClient, Room } from "matrix-js-sdk";
import type { Operation } from "../matrix/operationTypes";
import { getRoster, OPERATION_EVENT } from "../matrix/operations";
import {
  assignStations,
  createPlannedRoom,
  fleetPreflight,
  circuitAudiences,
  createCircuit,
  hasCircuitCreation,
  matchesCircuit,
  possibleRemoteCrew,
  remoteCrewFills,
  StationSetupError,
  type SeatInput,
} from "../matrix/stationSetup";

const activationNotice =
  "Roster activated. Each operator must now check assignment.";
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
      {value &&
        !selected &&
        !rooms.some(
          (r) => r.roomId === value && r.getInvitedMemberCount() > 0,
        ) && (
          <p className="text-xs text-amber-300">
            This {kind} room ID does not match an available private circuit.
          </p>
        )}
      {value && (
        <button
          type="button"
          className="text-xs text-brand-300 underline"
          onClick={() => choose("")}
        >{`Clear ${kind} selection`}</button>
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
          {value
            ? `Check the ${kind} room in Fleet preflight below.`
            : `No matching ${kind} room. Use Fleet preflight below to invite this group. Everyone must accept first.`}
        </p>
      )}
    </div>
  );
}

function stationInvite(client: MatrixClient, room: Room) {
  const me = client.getUserId();
  if (!me || room.getMyMembership() !== "invite" || isDirectRoom(client, room)) return;
  const event = room.currentState.getStateEvents("m.room.member", me);
  const content = event?.getContent();
  if (
    content?.membership === "invite" &&
    (content.is_direct === undefined || content.is_direct === false) &&
    (room.isSpaceRoom() || hasCircuitCreation(room))
  ) return event;
}

export function StationInvites({ client }: { client: MatrixClient }) {
  const [error, setError] = useState(false);
  const [joining, setJoining] = useState(false);
  const invites = client.getRooms().flatMap((room) => {
    const invite = stationInvite(client, room);
    return invite ? [{ room, invite }] : [];
  });
  if (!invites.length) return null;
  return (
    <section className="space-y-2 p-3 text-xs text-slate-300">
      <strong>Invitations</strong>
      <p>Check the sender and room ID with your crew before joining.</p>
      {invites.map(({ room, invite }) => (
        <div key={room.roomId} className="break-all">
          <bdi className="block font-semibold">{room.name}</bdi>
          From{" "}
          <bdi>{invite.getSender() ?? "Unknown sender"}</bdi>
          <bdi className="block select-text text-slate-400">{room.roomId}</bdi>
          <button
            className={action}
            disabled={joining}
            onClick={async () => {
              setJoining(true);
              setError(false);
              try {
                const current = client.getRoom(room.roomId);
                if (!current || stationInvite(client, current) !== invite) throw Error("Invitation changed");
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
  roll,
}: {
  client: MatrixClient;
  operation: Operation;
  roll?: RollCall;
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
            role: typeof e.role === "string" ? e.role : "",
          } as SeatInput,
        ]),
      ),
  );
  const players = op ? joinedPeople(op) : [];
  const members = players.map((p) => p.userId);
  function addCrew(ship: string, picks: PickedSeat[]) {
    const current = client.getRoom(operation.id);
    if (
      working ||
      !current ||
      current.getMyMembership() !== "join" ||
      client.getUserId() !== operation.commanderId
    )
      return false;
    const updated = assignStandby(
      current.getJoinedMembers().map((member) => row(member.userId)),
      ship,
      picks,
    );
    if (!updated) return false;
    setRows(new Map(updated.map((s) => [s.userId, s])));
    setResult("");
    return true;
  }
  function row(userId: string): SeatInput {
    return (
      rows.get(userId) ?? { userId, shipId: "", circuitId: "", orders: false }
    );
  }
  function edit(user: string, patch: Partial<SeatInput>) {
    setResult("");
    setRows(new Map(rows).set(user, { ...row(user), ...patch }));
  }
  function transfer(id: string, ship: string) {
    if (working) return;
    const updated = moveSeat(seats, id, ship);
    if (updated === seats) return;
    if (!ship && row(id).orders) setCommand("");
    setRows(new Map(updated.map((s) => [s.userId, s])));
    setResult("");
  }
  function applyCircuit(users: string[], circuitId: string) {
    setResult("");
    const next = new Map(rows);
    for (const id of users) next.set(id, { ...row(id), circuitId });
    setRows(next);
  }
  const seats = members.map(row);
  const { own, crew, orders } = circuitAudiences(seats, operation.commanderId);
  const assigned = seats.filter((e) => e.shipId || e.circuitId || e.orders);
  const report =
    me === operation.commanderId
      ? fleetPreflight(client, operation.id, org, assigned, command)
      : null;
  const crewIds = new Set(seats.map((seat) => seat.circuitId));
  const sharedRoom = crew.every((id) => row(id).circuitId === own?.circuitId);
  const rooms = me === operation.commanderId ? client.getRooms() : [];
  const organizations = rooms.filter(
    (r) =>
      r.roomId !== operation.id &&
      r.isSpaceRoom() &&
      r.getMyMembership() === "join" &&
      (r.getMember(operation.commanderId)?.powerLevel ?? 0) >= 100,
  );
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
      {config?.leadSetup === true && me !== operation.commanderId && (
        <UnitLeads
          client={client}
          id={operation.id}
          org={org}
          seats={seats}
          players={players}
        />
      )}
      <details>
        <summary className="cursor-pointer">Create a private circuit</summary>
        <p className="my-3">
          Ship leads: invite only your own crew. You are included automatically.
          {me === operation.commanderId &&
            " You can use Assign crew → Fleet preflight instead to build both rooms from the draft."}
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
        {invite.length > 0 && (
          <p className="my-2 break-all text-xs">
            Invite now: {invite.join(", ")}{" "}
            <button
              type="button"
              className="text-brand-300 underline"
              onClick={() => setInvite([])}
            >
              Clear invitees
            </button>
          </p>
        )}
        <button
          className={action}
          disabled={!name.trim()}
          onClick={() =>
            void run(async () => {
              const id = await createCircuit(
                client,
                name,
                invite,
                operation.id,
              );
              setName("");
              setInvite([]);
              return `Send this room ID to the commander: ${id}`;
            })
          }
        >
          Create & invite
        </button>
      </details>
      {me === operation.commanderId && (
        <details>
          <summary className="cursor-pointer">Assign crew</summary>
          <button
            type="button"
            className="my-2 rounded-md border border-cyan-800 px-3 py-2 font-semibold text-cyan-200 hover:bg-cyan-950"
            onClick={(event) => {
              const target = event.currentTarget
                .closest("details")
                ?.querySelector<HTMLElement>('[aria-label="Fleet preflight"]');
              target?.scrollIntoView({ block: "start" });
              target?.focus({ preventScroll: true });
            }}
          >
            Go to roster activation ↓
          </button>
          <p className="my-3">
            Choose an organization you administer. If the list is empty, open
            Fleet organizations in the Operations sidebar first. Add ships and
            choose Add crew on each one, including a seat for yourself. Only
            checked listeners receive orders.
          </p>
          <p className="my-3">
            Choose existing rooms below the roster or create new ones in Fleet
            preflight. Only joined, encrypted rooms with the exact audience
            appear. Verify the full ID, not just the name. For other ships,
            {config?.leadSetup === true
              ? "use Ship and squad leads below the draft or "
              : ""}
            paste the room ID from each crew lead. The server checks those rooms
            when operators check assignment.
          </p>
          <select
            className={`${field} w-full`}
            aria-label="Organization"
            value={org}
            onChange={(e) => {
              setResult("");
              setOrg(e.target.value);
            }}
          >
            <option value="">Organization space</option>
            {organizations.map((r) => (
              <option key={r.roomId} value={r.roomId}>
                {r.name} · {r.roomId}
              </option>
            ))}
          </select>
          <FleetBoard
            seats={seats}
            players={players}
            roll={roll}
            addCrew={addCrew}
            commander={me}
            organization={
              organizations.some((room) => room.roomId === org) ? org : ""
            }
            replaceDraft={(next) => {
              setRows(new Map(next.map((seat) => [seat.userId, seat])));
              setCommand("");
              setResult("");
            }}
            busy={working}
            move={transfer}
            setRole={(id, role) => edit(id, { role })}
            setOrders={(id, orders) => {
              edit(id, { orders });
              setCommand("");
            }}
            setCircuit={applyCircuit}
          />
          {config?.leadSetup === true && (
            <UnitLeads
              client={client}
              id={operation.id}
              org={org}
              seats={seats}
              players={players}
              apply={(next) => {
                setRows(new Map(next.map((s) => [s.userId, s])));
                setResult("");
              }}
            />
          )}
          <details className="my-3">
            <summary className="cursor-pointer text-xs text-slate-400">
              Individual ship and room IDs
            </summary>
            {members.map((id) => (
              <div key={id} className="my-3">
                <div className="mb-1 break-all">{id}</div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    className={field}
                    placeholder="Ship"
                    aria-label={`Ship for ${id}`}
                    value={row(id).shipId}
                    onChange={(e) => transfer(id, e.target.value)}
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
                        onChange={(e) => {
                          edit(id, { orders: e.target.checked });
                          setCommand("");
                        }}
                      />{" "}
                      Orders
                    </label>
                  )}
                </div>
              </div>
            ))}
          </details>
          {remoteCrewFills(seats, row(me).shipId)
            .filter(({ id }) => possibleRemoteCrew(client, id))
            .map(({ ship, id, empty }) => (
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
              choose={(id) => {
                setResult("");
                setCommand(id);
              }}
            />
          )}
          <input
            className={field}
            placeholder="Orders room ID (optional)"
            value={command}
            onChange={(e) => {
              setResult("");
              setCommand(e.target.value.trim());
            }}
          />
          {report && (
            <FleetPreflight
              client={client}
              commander={me}
              organization={org}
              assigned={assigned}
              report={report}
              crewId={sharedRoom && own ? own.circuitId : ""}
              ordersId={command}
              receipt={result === activationNotice ? result : undefined}
              reviewAgain={() => setResult("")}
              activate={() =>
                void run(async () => {
                  await assignStations(
                    client,
                    operation.id,
                    org,
                    assigned,
                    command,
                  );
                  return activationNotice;
                })
              }
              create={(plan) =>
                void run(async () => {
                  const id = await createPlannedRoom(
                    client,
                    operation.id,
                    org,
                    assigned,
                    plan,
                  );
                  if (plan.kind === "crew") applyCircuit(plan.members, id);
                  else setCommand(id);
                  return `Created ${plan.kind} room. Verify its membership before activation: ${id}`;
                })
              }
            />
          )}
        </details>
      )}
      {result && result !== activationNotice && (
        <p role="status" className="select-text break-all text-brand-300">
          {result}
        </p>
      )}
    </fieldset>
  );
}