import { useRef, useState } from "react";
import type {
  Category,
  ChannelAccess,
  LayoutState,
  Rules,
} from "../matrix/layoutTypes";
import {
  accessChanges,
  changeListing,
  draftWelcome,
  welcomeChannels,
  type ListingAction,
} from "../matrix/channelAccess";
import type { RoleState } from "../matrix/communityRoles";
import { channelRole, decision, moveItem, previewChanges, viewOverrides } from "../matrix/layoutEdit";
import { IndependentAccess, Order } from "./LayoutEditor";
import "./channelOrganizer.css";

interface Props {
  state: LayoutState;
  roles?: RoleState;
  roleSidebar?: boolean;
  saveOrder: (categories: Category[]) => Promise<void>;
  saveAccess: (access: ChannelAccess) => Promise<void>;
  dirty: (value: boolean) => void;
  busy: boolean;
}
// This tab has the layout, not the role directory. Show exact subject IDs;
// Permissions resolves names and simulates combined roles and member overrides.
function viewSummary(rules: Rules) {
  const everyone = rules["@everyone"]?.view;
  const overrides = viewOverrides(rules);
  return `@everyone: ${everyone === undefined ? "Allow (default)" : decision(everyone)}` +
    (overrides ? ` · ${overrides}` : "");
}

function listingRules(categories: Category[], saved: ChannelAccess, draft: ChannelAccess) {
  const added = new Set(draft.published.filter((id) => !saved.published.includes(id)));
  return categories.flatMap((group) => {
    const channels = group.channels.filter((ch) => added.has(ch.id));
    if (!added.has(group.id) && !channels.length) return [];
    return [
      `${group.name} (${group.id}) · Category View · ${viewSummary(group.rules)}`,
      ...channels.filter((ch) => !ch.synced).map((ch) =>
        `${group.name} / ${ch.name} (${ch.id}) · Independent View · ${viewSummary(ch.rules)}`),
    ];
  });
}

export function ChannelOrganizer({
  state,
  roles,
  roleSidebar,
  saveOrder,
  saveAccess,
  dirty,
  busy,
}: Props) {
  const [subject, setSubject] = useState("@everyone");
  const [pick, choose] = useState("");
  const [order, sort] = useState<Category[]>();
  const [access, setAccess] = useState<ChannelAccess>();
  const [review, preview] = useState(false);
  const [error, fail] = useState("");
  const pending = useRef(false);
  const categories = order ?? state.categories;
  const current = access ?? state.channelAccess;
  const group =
    categories.find(
      (c) => c.id === pick || c.channels.some((h) => h.id === pick),
    ) ?? categories[0];
  const active = group?.channels.find((h) => h.id === pick) ?? group;
  const items = active === group ? categories : group.channels;
  const lines = order
    ? previewChanges(state.categories, order)
    : access && state.channelAccess
      ? accessChanges(categories, state.channelAccess, access)
      : [];
  const audience = review && access && state.channelAccess
    ? listingRules(categories, state.channelAccess, access) : [];
  const locked = busy || !!error;
  const disabled = locked || !!order;
  const snapshot = { ...state, channelAccess: current };
  const welcome = roles && roleSidebar && !order && welcomeChannels(snapshot, roles, subject);
  const eligible = welcome && group ? group.channels.filter(c => welcome.eligible.has(c.id)).length : 0;
  function addWelcome() {
    if (!roles || !welcome || disabled || !group || review) return;
    const next = draftWelcome(snapshot, roles, subject, group.id);
    if (!next || !state.channelAccess) return;
    const different = accessChanges(categories, state.channelAccess, next).length > 0;
    setAccess(different ? next : undefined);
    dirty(different);
  }
  function change(next: Category[]) {
    const different = !!previewChanges(state.categories, next).length;
    sort(different ? next : undefined);
    dirty(different);
  }
  function listing(id: string, action: ListingAction) {
    if (!current || !state.channelAccess || disabled) return;
    const next = changeListing(categories, current, id, action);
    const different = !!accessChanges(categories, state.channelAccess, next)
      .length;
    setAccess(different ? next : undefined);
    dirty(different);
  }
  function reset() {
    sort(undefined);
    setAccess(undefined);
    preview(false);
    fail("");
    dirty(false);
  }
  async function save() {
    if (!review || pending.current || locked || !lines.length) return;
    pending.current = true;
    try {
      if (order) await saveOrder(order);
      else if (access) await saveAccess(access);
      reset();
    } catch (e) {
      fail(
        (e instanceof Error ? e.message : "Save not confirmed.") +
          " Check the draft, discard it and refresh before editing again.",
      );
    } finally {
      pending.current = false;
    }
  }
  if (!group)
    return (
      <p>
        No managed channels. Choose Create to add a category or manage an
        existing net, or import a template.
      </p>
    );
  const hasListed = current?.published.includes(group.id);
  const anyUnlisted = group.channels.some(
    (h) =>
      !current?.archived.includes(h.id) && !current?.published.includes(h.id),
  );
  return (
    <div className="le-editor co-panel">
      {review ? (
        <section className="le-review" aria-label="Review channel changes">
          <h3>Review channel changes</h3>
          {access && (
            <>
              <p>
                All eligible members can discover these listings and choose Join.
                A preview role does not limit the audience. Listing does not change permissions or join anyone.
              </p>
              <p>
                Stopping a listing withdraws pending Browse requests, but keeps
                existing members and manual invitations. Deny View on the room
                to revoke access.
              </p>
              {access.archived.some(
                (id) => !state.channelAccess?.archived.includes(id),
              ) && (
                <p className="le-warning">
                  Archiving removes the channel from the Lounge and revokes
                  other members’ access. It preserves the room and its rules.
                  Messages already downloaded cannot be recalled. Restoring does
                  not rejoin people. Restore archived rooms before transferring
                  ownership.
                </p>
              )}
            </>
          )}
          <ul>
            {lines.map((line, i) => (
              <li key={i}>
                <bdi>{line}</bdi>
              </li>
            ))}
          </ul>
          {audience.length > 0 && (
            <>
              <h4>Saved View rules for new listings</h4>
              <p>Synced rooms use category rules. Discovering and joining an independent room
                through the listing requires View on both category and channel.
                Overrides show role or member IDs; check names and exceptions in Permissions.</p>
              <IndependentAccess roleSidebar={roleSidebar} />
              <ul>
                {audience.map((line, i) => <li key={i}><bdi>{line}</bdi></li>)}
              </ul>
            </>
          )}
        </section>
      ) : (
        <div className="le-columns">
          <Order
            categories={categories}
            choose={choose}
            selected={active.id}
            change={change}
            locked={locked || !!access}
            archived={current?.archived}
          />
          <section className="le-detail">
            <h4>{active === group ? "Category" : "Channel"}</h4>
            <h3>
              <bdi>{active.name}</bdi>
            </h3>
            <small>
              <bdi>{active.id}</bdi>
            </small>
            <div className="co-tools">
              <button
                disabled={locked || !!access || items[0].id === active.id}
                onClick={() =>
                  change(moveItem(categories, active.id, items[0].id))
                }
              >
                Move to top
              </button>
              <small>
                {active === group
                  ? "Moves the whole category and its channels."
                  : "Moves this channel to the top of its category."}
              </small>
            </div>
            {current ? (
              <>
                {roles && welcome && (
                  <section className="co-welcome" aria-label="New member preview">
                    <h4>New member preview{access ? " · draft" : ""}</h4>
                    <label>Preview access
                      <select value={subject} disabled={locked} onChange={e => setSubject(e.target.value)}>
                        <option value="@everyone">Starter label only</option>
                        {roles.roles.filter(channelRole).map(role => (
                          <option key={role.id} value={role.id}>{role.name} · {role.id.slice(0, 8)}</option>
                        ))}
                      </select>
                    </label>
                    <strong>{welcome.listed} discoverable · {welcome.unlisted} invite-only · {welcome.blocked} blocked</strong>
                    <small>Across all active channels. {subject === "@everyone"
                      ? "Member, Guest and Recruit use the default View rules."
                      : "One role only, without personal overrides. Assign it under Role assignments."}</small>
                    {welcome.blocked > 0 && <small>For blocked channels, check category and channel View in Permissions first.</small>}
                    {eligible > 0 && <>
                      <button type="button" disabled={disabled} onClick={addWelcome}>
                        Draft {eligible} {eligible === 1 ? "listing" : "listings"} in {group.name}
                      </button>
                      <small>Includes the category. Listings are visible to everyone with View, not just this preview audience. Review before saving.</small>
                    </>}
                  </section>
                )}
                <h4>List by permissions</h4>
                <p>
                  For restricted rooms, use Permissions → Make private, then Add role or member.
                  Preview and save there. Then check only the rooms to publish here.
                  Members need View on both category and channel to discover and join.
                  Unlisted rooms stay invite-only.
                </p>
                {group.channels.some((ch) => !ch.synced) && (
                  <IndependentAccess roleSidebar={roleSidebar} />
                )}
                <small>Category View · <bdi>{viewSummary(group.rules)}</bdi></small>
                <div className="co-list-head">
                  <label>
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={!!hasListed}
                      onChange={() =>
                        listing(group.id, hasListed ? "hide" : "publish")
                      }
                      aria-label={`List category ${group.name}`}
                    />
                    <strong>
                      <bdi>{group.name}</bdi>
                    </strong>
                  </label>
                  <button
                    disabled={disabled || (!anyUnlisted && hasListed)}
                    onClick={() => listing(group.id, "group")}
                  >
                    List all in category
                  </button>
                </div>
                <small>
                  Listing a channel also lists its category. Uncheck the
                  category to stop listing all its channels.
                </small>
                <div className="co-rows">
                  {group.channels.map((ch) => {
                    const archived = current.archived.includes(ch.id),
                      listed = current.published.includes(ch.id);
                    return (
                      <div
                        key={ch.id}
                        className="co-row"
                        data-picked={ch.id === active.id}
                      >
                        <label>
                          <input
                            type="checkbox"
                            disabled={disabled || archived}
                            checked={listed}
                            aria-label={`List channel ${ch.name}`}
                            onChange={() =>
                              listing(ch.id, listed ? "hide" : "publish")
                            }
                          />
                          <span>
                            <bdi>{ch.name}</bdi>
                            <small>
                              {ch.kind === "text" ? "Text" : "Voice"} ·{" "}
                              {archived
                                ? "Archived"
                                : ch.synced
                                  ? "Synced"
                                  : "Independent"}
                            </small>
                            {!archived && !ch.synced && (
                              <small>View · <bdi>{viewSummary(ch.rules)}</bdi></small>
                            )}
                          </span>
                        </label>
                        <button
                          aria-label={`${archived ? "Restore" : "Archive"} ${ch.name}`}
                          disabled={disabled}
                          onClick={() =>
                            listing(ch.id, archived ? "restore" : "archive")
                          }
                        >
                          {archived ? "Restore" : "Archive"}
                        </button>
                      </div>
                    );
                  })}
                </div>
                <p>
                  Archive removes a channel from the Lounge without deleting its
                  history. Restore brings it back as invite-only.
                </p>
              </>
            ) : (
              <p>
                Ordering works on this server. Archiving and permission-based
                discovery require a server update.
              </p>
            )}
          </section>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="le-actions">
        <small role="status">
          {busy
            ? "Saving…"
            : order
              ? "Save the order before changing access."
              : access
                ? "Save access before reordering."
                : "Select a category or channel to manage it."}
        </small>
        <button disabled={busy || !lines.length} onClick={reset}>
          Discard
        </button>
        {review ? (
          <>
            <button disabled={busy} onClick={() => preview(false)}>
              Back to editing
            </button>
            <button
              className="le-primary"
              disabled={locked}
              onClick={() => void save()}
            >
              Save changes
            </button>
          </>
        ) : (
          <button
            className="le-primary"
            disabled={locked || !lines.length}
            onClick={() => preview(true)}
          >
            Preview changes
          </button>
        )}
      </div>
    </div>
  );
}
