# Lounge, Operations and ship radio

This guide follows the [v0.4.0-alpha.3 source](https://github.com/HailingFrequency/hailfreq/tree/v0.4.0-alpha.3). The alpha binaries are still in an unpublished draft. [Run the client from source](../../docs/development.md) or [build a package](../../docs/build.md). If you're running `./ship-radio`, see the [standalone test bench](../README.md).

- [Join a Lounge call](#first-login-in-the-lounge) or [set up a community](#community-setup).
- [Schedule an operation](#schedule-an-operation), [offer a ship](#personal-hangar-and-ship-offers) or [try a small operation](#try-a-small-operation).
- [Set radio shortcuts](#push-to-talk-while-playing), [adjust your mix](#radio-mix) or [run the Linux checks](#reproduce-on-linux).

For community invitations, reviewed registration, roles and managed channels, use the matching [development bridge](../../../server/bridge/README.md), not the separately published `kit-v0.3.1` archive. Build the [authorization service](../../../server/livekit-auth/README.md) from the same revision as the client. It uses your Matrix sign-in and needs access to Synapse. On the homeserver origin, Lounge voice uses `/lk-auth/token` and ship radio uses `/lk-auth/station`. The public LiveKit URL must work from every client. Use HTTPS/WSS outside the isolated lab. Read the [trust boundaries](#trust-boundaries) before testing. Don't use confidential speech.

## First login in the Lounge

The steps below use the default **Hold to talk** mode. See [Voice & Audio](../../../docs/ALPHA.md#set-up-voice) for shortcuts, other input modes, room overrides and local mic testing.

**Joining an existing group?** Ask the organizer for a community invitation. Verify the server address. For a new account, check the lowercase login ID and display name before submitting. Save the private request code to resume after review; share only the short reference. Already signed in? Click the server name above the channel list → **Community invitations**. Preview the link or code if needed, then choose **Accept invitation** or **Request access**. Wait for approval if required.

**Joining rooms:** Signing in alone doesn’t enroll you. Enrolled members can choose **Join** beside an eligible listing in the Lounge sidebar or open **Browse channels**. **Join both** adds the category and selected room. For direct room invitations, check the sender and room ID under **Invitations** and choose **Accept invite** for each room you want. Net membership includes the main call. Joining a room doesn’t start audio.

1. Choose **Talk** beside the room you want to speak in. Clicking the room name only folds the participant list.
2. New Talk selections start muted. Click **Unmute microphone**, then hold down **Hold to talk** while speaking. Release to stop transmitting.
3. Choose **Listen** on another room to hear it without changing where you speak. **Stop** ends that Listen connection. **Talk net ×** leaves only the Talk room. The hang-up button (**Disconnect from channel**) leaves all Lounge audio.

Only connected calls supply live participant names. A membership list doesn't tell you who's listening. Leave Lounge audio before joining a crew or orders circuit. Lounge membership doesn't grant a seat or access to orders.

You can switch text rooms without changing your call. Search covers messages already loaded. The event card shows a joined operation to you; it isn't a post to the room. **Fleet signup** opens the desk without sending an RSVP. The community owner can hide Lounge shortcuts for events, fleet organizations and the personal hangar. **Theme** is local to your account and server. Dark is the default. You can switch to Carbon red or create a [custom theme](../../../docs/community/themes/README.md).

## Community setup

For an invite-only starter net, one organizer opens **Channel guide → Set up General → Create both channels**. The starter appears without an existing net or pending room invitations; enrolled non-owners may see **Find a channel** instead. The first creation reserves `#hailfreq-general` regardless of server admin status. A familiar name or alias isn't proof of ownership. The organizer starts in `#general`. A net manager can use **+ Channel** to add text rooms or separate voice calls. Use matching builds for independent calls.

For a managed layout, [choose a community owner](#server-settings) first. Creating General does not make it a managed category. The owner can use **Server settings → Channel settings → Create** to manage an existing net or add a category. Review permissions and check access with a separate test member before inviting the group. A Discord server template describes a layout; a regular Discord invite won't import it. Preview the supported channels and permission mappings before creating rooms. Accounts and messages stay behind.

For membership levels and role requirements, see [Set up a community](../../../docs/community/README.md).

**Creating a voice channel:** The owner’s Create form and fresh imports prepare encrypted voice automatically after the layout is saved. A newly created independent channel can finish while you are in a different call. No call starts and no microphone is activated. On Create, look for **Encrypted voice ready.** If sync takes longer and no key was sent, use **Finish encrypted setup** while disconnected. Do not recreate the channel. For an existing independent room or an uncertain write, disconnect and check **Server settings → Voice setup** first. Ready rooms are skipped. If a room shows **Needs setup**, ask everyone to disconnect, select it, review the selection and choose **Prepare selected**. Adopting or merging existing rooms does not refresh their keys.

**Someone new joins:** Keep the owner’s updated client in the Lounge, outside a call and out of setup dialogs. A live invitation acceptance can trigger fresh encrypted setup for that managed call. The owner’s device first checks the current layout, membership, joined-only history, encrypted room and every recipient’s access. It does not act on old joins or start a microphone. If the owner was offline, use the manual steps below. Manual setup also requires verified access. On a managed server the community owner needs the net in the saved layout. Check enrollment and **View**, **Listen** and **Connect** for every recipient on the category and applicable call. Resolve blocked listeners or incompatible history settings first; retrying cannot override them.

On a native server without the registration module, connect to an existing encrypted Lounge call and disconnect before using manual setup. The client checks the relay’s room name on connection. Use manual setup within five minutes of that successful connection. An unreachable registration endpoint alone never enables this route. In shared-history rooms, wait until no invitations are outstanding.

In **Channel guide → Invite to net**, check the local account and the exact rooms. Net membership includes the main voice call. The other player checks the sender and room IDs and accepts each invitation in **Lounge → Invitations**. If voice access is still missing after everyone joins, the authorized organizer selects **Finish voice setup** while disconnected. This refreshes voice access, not the room roster. To return to the step, reopen the same invitation with the same selected rooms. Existing memberships and pending invites are skipped. If someone else runs the group, ask for an invitation rather than creating another net.

**Checking your transmission:** In Hold mode, the level bar above **Hold to talk** reads the current microphone only during PTT. Hover or keyboard-focus the bar for destination, mic signal, outgoing audio and encryption. Grey is idle or muted; yellow means starting. Green **Transmitting** requires both recent mic signal and advancing encrypted outgoing audio packets. Amber **No mic signal** means packets are going out but the mic is below the detection threshold. Check your device or hardware mute. **TX unverified** means a measurement is unavailable, not necessarily that the call failed. Red **TX failed** means publishing failed or the stream is not healthy. Release and check the connection and microphone. Animated bars by a name indicate speaking activity, not recorded sound. These checks cannot tell whether a listener heard you; background noise can also register as a signal.

## Arrange the Lounge

Drag the channel divider or focus it and use the arrow keys. Double-click to reset. The top-right details button frees the entire column for chat. Fold Operations or Room members independently; the chat header’s Members button still opens the full list. Narrow windows automatically make room for chat without saving over desktop choices. The width and folds are local to this account and server.

The bottom-left account and gear buttons open personal settings. Audio devices starts the microphone meter only when selected here. Use **Voice guide** when disconnected. When connected, **In voice** shows the Talk and Listen rooms. The separate **Deafen and mute** button silences playback and mutes your mic. Undeafening leaves you muted. In a talk room the microphone button mutes or unmutes. Check the displayed destination before holding to talk; the hang-up button leaves all Lounge rooms.

## Server settings

Click the server name above the Lounge channel list. On narrow screens, open **Rooms** first. This hub shows what the signed-in account can do, not every action available on the server. On a new community a server administrator chooses **Choose a community owner**, reviews the full Matrix ID and explicitly confirms. After setup the owner can go to **Import from Discord** for a server template, **Layout backup & restore** for native layout JSON, or **Permissions** for channel access. A layout backup is not a backup of chat history, credentials or encryption keys. Registration review and invitations are separate from ownership; net administrators must leave voice to use the Admin board or Bridges.

### Channel order, removal and visibility

Open **Server settings → Channel settings → Channels** as community owner. Drag a category above General or use its up/down arrows. Select a category or channel and choose **Move to top** to skip repeated moves. Channels move within their category; parent changes would also change access and are not performed. Choose **Preview changes → Save changes**. Use **Create** to add or manage rooms. The Permissions tab retains its original order controls.

On an updated server, select a category. **Archive** removes a managed text or independent voice channel from the Lounge and revokes access for other members. It does not purge history or undo downloaded messages. **Restore** retains the rules, starts invite-only and does not rejoin anyone. Save ordering and access as separate reviewed changes. The category's native main voice call is not an independent channel.

For permission-based access, first check **Permissions** (especially @everyone, independent rooms and View). Under **Channels**, check the desired listings or **List all in category** and review the exact room list. Publishing a child also publishes its category. Enrolled members need View on both the category and the listed room. **New member preview** shows access for the selected role; the starter label grants nothing and the preview does not limit who sees a listing. Changes to View determine eligibility for listed rooms; unlisted and newly imported channels stay invite-only. Unlisting is not revocation: deny View to remove existing access. Layout exports omit archived rooms and listing settings.

Community members can use **Browse channels** to see eligible rooms and choose **Join** or **Join both** (category and selected room). No separate manager invitation is needed for listed rooms. Joining does not connect voice or activate a microphone. The owner’s client may [refresh voice access](#community-setup) separately. Do not invite someone again just to deliver keys. Server login alone is not proof of directory membership; owners can review members under **Server settings → Role assignments**.

Restore archived rooms before transferring ownership: the recipient must join all managed rooms. Restoration remains blocked until outstanding memberships and invitations have been removed. Unlisting withdraws pending self-service invitations, not existing joins or separate manual invitations.

### Import speed

The client reads the Discord template once. **Paced server import** means the matching server can create and link private rooms under the community owner's identity. The client sends only the room name, kind, parent ID and reviewed revision for each step. Keep this window open. The final save applies the reviewed permissions. **Standard Matrix import** means the server lacks this feature: a room may take about a minute after the initial burst. Pasting JSON or opening another importer won't make it faster. Do not restart a progressing import. On interruption wait for sync and check room IDs before reviewing again, especially if the last request was not confirmed.

### Existing names in Discord templates or layout backups

On the review screen, choose **Merge missing rooms** to keep matching categories, channels and custom roles. Review the counts, room IDs and permissions. A channel matches only within its category and with the same type. Matching custom roles retain their members and authority and are used for template rules in new rooms. New rooms inside an existing category have independent template permissions; review them before inviting people. The importer does not overwrite existing permissions or history.

If you created General with **Set up General**, it may not be managed yet. To add channels there, check **Manage the listed existing nets** only after verifying the listed nets and rooms. This separate first step applies default channel rules and can restrict invitations or moderation. The main voice call stays on the net. Check **I reviewed the layout and warnings** and choose **Add missing rooms**. A repeat with no additions is disabled. **Import separate copies** creates new rooms and numbers conflicting categories and roles instead of merging. If the target is ambiguous or inaccessible, verify your rooms or use separate copies, never delete a room to unblock import. If interrupted, check completed changes before retrying. For a failed merge, use **Refresh for a new review**. Verify each listed channel ID before approving recovery with template rules. Only matching, owner-created, linked private channels with no other members or invitations are eligible. Do not invite people until permissions are confirmed.

## Private messages

In the Lounge, choose **Messages → New conversation**. Search people you share rooms with, or enter a local username or full Matrix ID. Check the exact account before choosing **Send message request**. Clicking a member in the room sidebar, choosing **More → Message** beside a sender or choosing **Message** in **Server members** starts the same flow. You can also right-click a directory entry. A name alone does not verify identity.

The recipient opens **Messages → Message requests**, checks the account and room ID, and chooses **Accept request** or **Decline**. Neither opening a profile nor seeing a request joins a room. Wait for both accounts to join before sending. The private composer supports text, not attachments. Enter sends; Shift+Enter adds a line. The thread is separate from the selected channel and voice route. Use **Recent**, **Unread** or **Load earlier messages** to review available history. Decryption depends on having the appropriate Matrix device keys. Do not use these alpha builds for sensitive material.

**Mute** silences notifications. **Block** hides messages and requests from this account in the private inbox. Check **Blocked** to undo it. This is not a server ban, removal from a shared channel or deletion of either party’s history. Message text is encrypted, but room membership and delivery metadata are not secret from the homeserver. Keep drafts in the window until sent; they are not saved to disk by the inbox.

## Operations desk

Choose **Operations** and open an event by its full name. Identical names include their room ID. The event list, calendar, fleet organizations and personal hangar share one sidebar; use the Operations menu when the window is narrow. Select the current event to return from a channel. Switching events closes the station and discards unsaved assignments; the event list asks first. Opening **Briefing** or moving between **Roll call** and **Radio desk** does not itself connect or disconnect voice.

Use **Standby only** to find unassigned players, **Ship offers** to view current offers, or **View my crew** to show the people on your assigned ship. These filters work on the published roster, not an unsent fleet draft. **All crew** restores the roster scope. Clear a text search separately. The footer shows station status. **Open radio desk** only navigates; verify the assignment before joining muted.

## Roll call

The commander can opt in to **Enable crew RSVP and check-in** when creating a new operation. Replies are unencrypted Matrix state, even in an encrypted Space. Clearing a reply replaces its current value, not its history. The RSVP option preserves existing power rules and adds member access for `org.hailfreq.attendance` only. The client checks both the opt-in and the synced rule; existing operations are not migrated.

A joined member can choose **Going**, **Maybe** or **Can't go** before assignment. Only a member marked Going with an active seat can check in. A new time or membership invalidates that reply; a replacement roster clears check-ins but keeps RSVPs. A new membership event, even a profile update, can require a fresh reply. Only the sender's own state key counts. After sending, wait for Matrix to sync your reply before changing attendance again. The client checks for changes already synced before sending, not simultaneous writes yet to arrive from other devices.

With **Going** or **Maybe**, optionally choose a **Preferred role** and press **Share preference**. This publishes one role label to the operation with your unencrypted RSVP, not just to the commander. It does not assign you. Check-in and switching between Going and Maybe keep the preference. **Clear preference** removes it from your current reply without changing your seat or check-in. Declining or clearing the reply removes the preference too. Older clients can drop it when updating attendance.

Filter roll call by part of a player name, full account ID, ship, assignment or preferred role. Counts still describe the full fleet. Display names can repeat; check the account ID underneath.

These are self-reports, not live voice status. Changing an RSVP does not release the seat or revoke access. Manage seats and private circuit membership separately. Roll call and Radio desk share a connection; use the footer to mute or leave. Joining is available only on Radio desk after checking the assignment.

## Personal hangar and ship offers

In **My hangar → Import from HangarXPLOR**, follow the walkthrough to download `shiplist.json` (recommended) or `shiplist.csv` in RSI My Hangar with the HangarXPLOR extension. Files stay on the device. Check quantities, skipped rows and variants. CSV ship nicknames can hide the model. Choose the extra copies to add; matching counts existing models without changing call signs, crew or availability. The import is limited to 2 MiB, 5,000 input rows and 200 saved ships. This is not a live sync. Keep exports private.

**Operations → My hangar** is local to the signed-in Matrix ID on this device. Save a model, a unique call sign, and up to twelve named crew configurations. Pilot is included; each configuration can add up to 31 required or optional positions. Use suggestions, edit them or select Pilot only. Changing availability, editing a configuration or deleting the ship does not update a previously shared offer. The library uses local storage, not encrypted storage. Sign-out requests removal; it does not erase published Matrix history.

In an operation with attendance enabled, choose **Going → Bring a ship**. Select a configuration and review exactly what will be published. Only confirmation sends the ship’s model, call sign and listed positions alongside your existing RSVP as unencrypted state visible to the operation. A new offer replaces your previous one. Withdraw it separately, or switch away from Going. A time change invalidates the offer with the reply. Clients without offer support can drop an offer when changing attendance.

Commanders can draft a standby pilot under their offered call sign in **Fleet setup**. Only the pilot is placed; crew positions are planning suggestions, not reservations or permissions. No room, orders access or live assignment is created. The draft stays separate from later offer changes. Room review and activation remain explicit.

`shipCatalog.json` uses the offline 2026-12-21 catalogue supplied with the Hailing Frequency hangar prototype (FleetYards models/positions and HangarXPLOR aliases and variants, MIT notice in the catalogue and UI). The list is not a live flight-readiness or ownership check. No game login or external lookup is required. Custom models are supported.

## Optional captain and squad lead setup

When creating a new operation, select **Enable ship and squad leads**. This is independent of RSVP. The app preserves existing power rules and requests only two new state event permissions: `org.hailfreq.lead.request` at 100 and `org.hailfreq.lead.reply` at 0. Older operations retain manual setup. These events are **unencrypted operation state**, including member IDs, the crew room ID, suggested roles and membership references. Room IDs are not keys. Withdrawing a request does not erase its history.

1. Commander: choose your organization and assign yourself first. Make a separate named ship or squad for each private crew. Under **Ship and squad leads**, choose a Captain or Squad lead from that crew, review the exact members, then **Send to lead**. Both duties have the same scope: one crew (up to 32 people), not a group of multiple ships. No title, request or reply grants orders, operation admin, or access to other crews.
2. Lead: in **Fleet setup**, choose optional roles, review the invitation list, and create the private crew room. You administer that room, not the fleet. Only the assigned people are invited. Wait for each person to accept, then **Send crew plan**. A room made for this request is found again on reopening; unsent role edits are local. Do not retry an ambiguous room creation until you check for an existing room.
3. Commander: **Review crew plan → Apply crew plan** fills the matching draft seats, without joining that room or copying IDs. Unspecified roles keep your choices. Review the roles and set orders separately. Finish your own crew and orders in preflight as usual. Only the commander activates. A reported remote room is not proof of audience: station authorization checks actual membership on the server.

Editing a local draft does not cancel an invitation. Withdraw an outstanding request before changing the lead or moving people. Withdrawal stops further work once synced; it cannot recall invitations, undo an applied draft, delete rooms or interrupt an action already sent. A changed operation event or membership invalidates a request. Use one editing device per person. Do not post sensitive information here.

## Try a small operation

On a bridge with creation permissions enabled, a server administrator must first choose a community owner. Creating a new group and event requires **Create organizations** and **Create missions**, respectively. These permissions do not grant control of existing groups or events.

1. In **Operations → Fleet organizations**, the commander names a group and selects **Create private organization**. Choose **Invite** beside a player or type part of a name. This lists eligible people from joined rooms and searches the server as you type. If the server hides a new account, type the exact local username (no @ or domain needed), choose **Review username**, and verify the account with the player. This fallback is not a directory match. Close the window to see incoming invitations. Verify the sender and room ID together before accepting. Wait for **Joined**. In Fleet setup the commander can also select a different joined Space where they have Matrix power level 100 or higher; this manager only edits local, non-federated groups created here by the current account with the required privacy and invitation rules.

   Create or select the operation separately. Choose **Invite crew to [operation name]** on the operation card or in the organization window. Filter the list by name. Select **Invite** next to one player or check several names and select **Review invitations**. Group searches stay in the joined member list. Switch to **People you know + server search** to look beyond it. Changing the source clears your selection. Review every account ID before sending. The receipt distinguishes sent invitations from unconfirmed ones; reopen the picker to check membership. A group invitation lasts beyond one operation, but grants no operation membership. An event invitation neither adds a member to the group nor changes any roster, seat, check-in or voice permission. Both memberships are required before assignment. Don't grant admin power to regular members.

   New groups and operations request admin-level invitations (100) without replacing the server's event rules. Existing rooms retain their own permissions. Matrix room membership and state, including group names and links, aren't confidential. Keep sensitive information out of names and descriptions.
2. Select the operation and choose **Fleet setup** while disconnected. If viewing a channel, return to **Operation desk** first. For delegated crews use the lead workflow above. For manual setup on each ship **other than the commander’s**, one member chooses **Create a private circuit**, names it and invites exactly the rest of that crew. The creator is automatically included and normally issues that circuit's media key. Send its room ID to the commander. This is an identifier, not a key. Do not invite the commander into other ships’ private rooms.
3. Accept circuit invitations. Under **Assign crew**, the commander selects an organization and adds named ships to the fleet draft. Choose **Add crew** on a ship to select one or more standby players, including yourself. Search by partial name and optionally enter roles. When volunteers are available you can filter by preferred role. Select a player, then use their suggested role or type a different title. Searching or filtering by role does not drop other selections. Changing a preference later never edits the draft. Selections survive searches. **Going only** is available when replies are enabled; remove any selected players who are not Going or turn off the filter before adding them. Cancel discards the selection. Adding crew clears that ship’s room ID and gives new seats no orders access. You can still drag a name or use its move menu. You can type a role or pick a suggestion such as Ship lead or Squad lead. Roles are labels, not grants: only the commander transmits on orders and only explicitly checked listeners receive it. Moving someone clears their role and the old and new ship room IDs because membership changed. Standby also clears orders access for that seat. Moving between ships retains the explicit listener choice. Empty ships are draft-only.

   **Preview seat** shows who each assigned person would speak to and whose orders they could hear. It follows the local draft only. It neither checks room membership nor changes an active radio.

   **Fleet preflight** lists the commander’s own crew and, separately, the commander and checked orders listeners. Use **Review crew room** or **Review orders room** to inspect the proposed audience. Cancel makes no room. Confirming creates a private room, sends any listed invitations immediately and fills the draft. Editing the draft later does not withdraw invites or delete rooms. Wait for each invitee to accept; if an invitation fails, inspect the room before creating another. Alternatively choose existing matching private rooms and verify their full IDs. Apply the lead's plan or paste each other ship's private room ID once on its card. Review any inconsistent IDs under **Individual ship and room IDs**; the server checks remote membership when operators check assignment. Use **Go to roster activation** under **Assign crew** to jump to the checklist. The message above **Activate roster** names the next blocker, including pending invitees. **Local checks passed** is not a server authorization or a voice connection. **Activate roster** rechecks the draft, replaces the assignment snapshot and requires fresh keys. Draft edits are local until activation. They survive switching desk tabs, not joining voice or leaving the operation desk. Use one editor. If a write fails, check the roster before trying again.
4. **Check assignment** opens **Radio desk**. Review your ship and audience in **Your assignment**. Only the optional role label comes from the local roster; the server supplies the routes. If the assignment changes before joining, check it again. The designated lead of each circuit joins first. **Join muted** creates a key automatically only if the lead can establish that the current generation has no key in the available history. A roster change creates a new generation. It does not silently admit anyone or restore transmission. Use **Issue new … key** for deliberate manual replacement. Key events are encrypted timeline messages, not state events. Allow time to sync. If a device cannot decrypt the latest key, fix Matrix encryption first. The lead can issue a new one; everyone on that circuit must rejoin.
5. Leave other voice nets on this server. **Join muted** connects crew and the commander's outgoing orders route. Authorized listeners can select **Listen to orders on join** for this entry only. Checking again or leaving resets the choice. Otherwise they join crew alone and can start or stop listening to orders later. **Use microphone → Unmute → hold to talk** with the mouse or Space on a focused talk button. Release or switch focus to stop local button transmission. **Leave** ends capture. Leaving the panel disconnects the station.

## Schedule an operation

Set an optional future start in local time when creating an operation. Open **Operations calendar** to see joined planning and active operations. The month uses local dates. Select a day for its starts, the month heading for the full month, or **Upcoming**, **Unscheduled** or **Earlier** across months. Earlier means a planned start has passed, not that the operation ended. Verify the commander and room ID when names repeat. Browsing keeps your station open; switching operations closes it and drops unsaved fleet edits.

The commander with Matrix state permission can set, move or remove the start. Review local and UTC times before saving. Use **Enter in UTC** for the second occurrence of a repeated local hour. Check the synced time after a change. Use one editor: concurrent Matrix writes can replace one another. A schedule never starts voice, activates a roster, invites people or confirms attendance.

Operation details and times are Matrix state, **not encrypted messages**. Do not include confidential notes. Clients at this tag read the initial `scheduledStart` and then the commander’s `org.hailfreq.schedule` state keyed by their Matrix ID. A null time explicitly clears the original start. Older clients may only see the original time. Editing this separate event leaves the voice authorization epoch unchanged.

## Reuse a fleet

Under **Assign crew**, choose the organization, then open **Fleet templates**. Save a named copy of your ships (including empty ones), assigned Matrix IDs and roles. Up to 40 templates are stored per commander and organization in this device’s local browser storage, not in Matrix. They survive a normal restart. Explicit sign-out clears that commander's templates across organizations. Do not put secrets in names or roles.

**Preview** matches full IDs against current operation members. Missing members are skipped, newcomers start on standby, and empty ships remain available. **Apply to draft** replaces the current local draft, clearing all circuit IDs and orders listeners. Recheck assignments and explicitly choose listeners and rooms before activation. **Update** and **Delete** require confirmation and affect only the selected saved copy, not an active roster.

## On the radio

Once joined, the roster shows only peers on your granted circuits. **Connected** is LiveKit presence, **Receiving** is an attached incoming PTT track, and **Speaking** also requires LiveKit voice activity. This is not proof of audible speech or a verified identity. Muting someone locally does not change these labels. **Not seen** is not proof that a player is offline. **Not monitoring** means you have not joined the orders circuit. Membership in an operation is not fleet-wide radio telemetry.

## Push-to-talk while playing

1. After **Join muted**, open **Set up global PTT**. Choose separate, unused controls for crew and orders. Only routes you can speak on appear. Set unwanted routes to **Off**. Select **Enable global PTT**. No game files or bindings are changed.
2. Check the displayed assignments. Before choosing a microphone, hold each key and look for **Held · muted** next to the correct audience. It must disappear when you let go. If not, disable global PTT and use the local buttons.
3. Release all keys. Select **Use microphone → Unmute**, then switch to the game. Global keys work outside Hailfreq, including other apps, unless restricted. Hold one at a time. Pressing a second key never transfers a live transmission; release and press again to switch. **Mute** stops transmission; **Disable global PTT** unregisters the controls. A 60-second global hold also disables the shortcuts as a stuck-key precaution. Enable them explicitly each time you rejoin.

Linux uses the desktop's GlobalShortcuts portal. It requires `/usr/bin/python3` with PyGObject/Gio and a supporting portal backend. On explicit enable, Hailfreq creates a hidden `org.hailfreq.client.desktop` entry in the user applications directory if none is installed. This identifies the portable app to the portal, does not enable autostart and never replaces an existing entry. Review the desktop prompt or previously assigned shortcuts. The desktop may reserve keys and may remember assignments. Hailfreq does not read raw Linux keyboard devices.

Windows offers F1–F24 and mouse side buttons 4/5. A local Windows PowerShell helper samples only assigned buttons using GetAsyncKeyState. Very short taps can be missed; hold to speak. Avoid controls already bound in other voice apps. If permissions are denied or the helper stops, the local talk buttons are still available.

Focused-app restrictions use the existing sampled window title/process check, not a game integration or security boundary. With that option enabled, Ship radio blocks global PTT without a matching focus result. Wayland cannot provide the required foreground information; use local buttons if you require focus restrictions.

## Radio overlay

After **Join muted**, choose a corner and enable **Show radio overlay**. It is off on every new station session. The read-only panel sits over the desktop, not just the game, and may be visible on a stream or screen share. It never reads game state. Leave the station or uncheck the option to remove it.

- **MIC OFF** means no capture device is selected. **MUTED** means a mic is selected but PTT is blocked. **READY** means PTT is available, not that anyone can hear you.
- **KEYING** is local setup. **TX CREW** or **TX ORDERS** means the local track has been published, not that anyone received it.
- **RX** shows a received PTT track, even during silence. Names are shortened Matrix localparts, not verified in-game handles. A count indicates additional concurrent transmitters. Orders show **Off** when not monitored and **Transmit only** for the commander.

Wayland needs a compositor with layer-shell support and `/usr/bin/python3` with PySide6 (Qt Quick, QML, SVG) and the LayerShellQt QML module. Windows and X11 use a separate non-focusable Electron window. Exclusive fullscreen or compositor policy may hide overlays; try borderless windowed mode. Overlay failure does not stop or mute the radio.

## Radio mix

After **Join muted**, expand **Radio mix**. These controls change only your playback. They do not change the microphone, who may listen or speak, which circuits you join, or anyone else's audio. A locally silenced transmission can still show up on the HUD.

- **Radio master** controls the station, not regular voice nets. Use the crew and orders sliders for independent volume and stereo balance. Center is the default. For headphones, try crew slightly left and orders slightly right. Keep both centered for mono playback.
- Orders controls are available only to assigned listeners. Select **Listen to orders** to actually receive that circuit. **Orders priority** lowers the crew signal by 60% by default during audible orders. Adjust **Crew reduction** from 0 to 100% or disable priority. This responds to audio level, not speech recognition: background noise can trigger it and very quiet audio may not. It holds for 180 ms through short gaps and fades back to your chosen level. A muted commander, silent track or zero orders volume won't keep crew ducked. If the detector fails, the mix still plays without automatic reduction.
- Adjust or locally mute individual speakers by full Matrix ID. This follows the person across circuits and operations. **Reset radio mix** restores centered, full-volume defaults and clears all of your local speaker overrides, including mutes for people outside this roster.

This device stores the mix per Matrix user in local browser storage, including IDs of speakers with overrides. Settings survive a normal restart; explicit sign-out clears them. Blocked storage limits changes to the current station session. No audio samples, credentials or room keys are saved by the mixer.

## Fan noise

The shared input defaults request browser noise suppression with automatic gain off. Enhanced in Voice & Audio applies the local filter to the next ship radio session as well as the Lounge. If fans are still audible, select **Extra fan suppression** after **Join muted** and before **Use microphone**. This adds a local RNNoise filter on outgoing crew and orders speech during push-to-talk. A gentle volume reduction between words softens residual noise without cutting the signal to silence. The station checkbox alone does not affect incoming audio, other apps or ordinary voice nets. The extra filter is off by default and the choice is saved in this profile. If the checkbox is already selected and locked by Enhanced, change **Voice & Audio → Noise suppression** and save before rejoining. Selecting it does not open the microphone.

Leave and rejoin to change the filter. Compare with it off if quiet words sound softer or the extra processing adds noticeable delay. A new filter starts with each press so previously buffered audio cannot follow you to another circuit. If setup fails, rejoin and turn the option off to use the standard microphone path.

## Trust boundaries

Run **one** [station authorization service](../../../server/livekit-auth/README.md) per LiveKit namespace. It retains Matrix credentials in process memory for short-lived authorization leases, checks membership every 5 seconds and sweeps station participants every 3 seconds. These are polling intervals, not guaranteed removal times. Existing or refreshed tokens can still connect between sweeps. The lab checks that an idle LiveKit participant without a client-side leave handler receives `PARTICIPANT_REMOVED` after leaving the organization.

- The auth service sees the Matrix bearer credential, room state and roster. It checks current joined rooms, authorized organization link, active operation, commander-authored roster and exact private circuit membership. Role labels and game handles grant nothing. The station namespace is separate from legacy voice rooms. The LiveKit grants allow microphone publishing on crew and commander-only publishing on orders, not data messages. The service does not receive the plaintext radio key through the station endpoint.
- The room name changes with operation, roster, organization link and pertinent membership events. Clients stop on relevant state changes and recheck authorization and current key IDs every 15 seconds. Join tokens last 60 seconds at issuance. Token expiry is **not** server-side eviction of established sessions. This is not instant revocation against an uncooperative client. Remove departed members from the underlying encrypted rooms, update the roster and issue fresh keys before resuming. Old keys cannot be recalled. A changed crew can use a fresh room.
- The test assumes trusted services, device enrollment and circuit leads. It does not prove independent device verification, recovery after disk loss, malicious-server resistance or security at scale. Matrix state (including assignments) is not secret. Key discovery searches the live timeline and up to three additional pages of 50 events per attempt. Incomplete history without a matching key, or an unreadable newer event from the lead, blocks automatic rotation. Use dedicated rooms and a single active lead device. No media keys or bearer tokens belong in reports.

## Restarting the desktop app

Closing the window hides it to the tray. Launching the same profile again restores that window without signing in again. Use tray → Quit for a full exit, including before switching builds. If a saved device is busy, allow the other copy to finish closing and choose **Retry saved device**. Do not delete the profile or sign out to release a lock.

After reopening, **Check assignment** waits for the active operation and for each local circuit to include the latest event reported by the homeserver. If the check times out, leave the microphone off and check again once sync catches up. Before automatic issuance, a lead with no matching key checks the latest event again and rescans the timeline. A temporarily empty local room is not evidence that the crew needs a replacement key.

- Complete Matrix encryption setup before quitting. Each homeserver, account and device has its own encrypted Matrix Rust SDK store in the desktop profile. The random store key and expected device fingerprint travel with the saved login inside Electron safeStorage, not app settings. Linux needs an unlocked keyring; the packaged app refuses basic_text and unknown backends. The development-only plaintext test switch is for disposable accounts only.
- Reopening checks the saved identity against the homeserver and the local fingerprint before starting sync. A network error, missing database, interrupted setup or locked keyring does not automatically erase the login. Retry after resolving a temporary problem. A legacy in-memory device cannot be reconstructed; sign in as a new device and use your existing recovery key. Signing in again replaces the stored login. Failure to recover an old device is not remote revocation: review old devices in your Matrix account.
- Quitting is not signing out. Explicit sign-out attempts Matrix logout and clears the local SDK store and saved login. Keep the separate Matrix recovery key safe. Do not copy a live profile between computers or assume local persistence replaces account backup. No radio auto-join or microphone activation on startup.

## Reproduce on Linux

Install the [bench prerequisites](../README.md#development), including Chromium and LiveKit, plus libseccomp. No private deployment or account is required. From the repository root in a fresh checkout:

```sh
npm --prefix client ci --ignore-scripts
npm --prefix server/livekit-auth ci --ignore-scripts
npm --prefix server/livekit-auth test
npm --prefix client run test:unit
sh client/radio/matrix/run.sh
```

`run.sh` builds a test-only Vite entry, resolves Python dependencies with uv, then launches disposable Synapse, livekit-auth, LiveKit and three separate Chromium contexts in a Linux network namespace without a default route. It uses temporary users, the real Matrix SDK and station component, fake microphones and muted output. The harness routes `/lk-auth/station` directly to the local service instead of running Caddy. It checks scoped key decryption, simultaneous decoded crew and orders tracks at the pilot, no orders at the gunner, dropping orders without losing crew, and leaving the organization during held PTT (capture stops and the next authorization returns 403). The pilot uses a disposable persistent Chromium profile. Its browser process is closed and relaunched; the runner retains only its test credentials in memory and checks the fingerprint, both decrypted circuits and muted entry. After a roster reduction, the test requires old keys to be rejected and new keys to arrive through muted join. It also checks duplicate-writer exclusion and SDK database removal on logout. This lab does not test the OS keyring, packaged Electron shell, physical audio output, WAN conditions or speech latency.

After the Matrix lab populates the uv cache, run the separate community checks from the repository root. These include [newcomer.py](newcomer.py) (one reviewed link, six channels, explicit join), sidebar visibility, channel access, layout rules and roles. They are not part of `run.sh`.

```sh
uv run --offline --no-project --python 3.12 \
  --with matrix-synapse==1.167.1 --with playwright==1.66.1 \
  unshare -Urnpf --kill-child --mount-proc sh -ec '
    ip link set lo up
    for check in newcomer roleSidebar channelAccess layout layoutIntegration roles; do
      python -IB "client/radio/matrix/$check.py"
    done
  '
```

The [packaged Linux tests](../packaged/README.md) separately check first-run isolation and the keyring, real Matrix login and restart (`--login`), and the three-station exercise with measured virtual audio output and logout (`--radio`). The login test also checks role-based listings, explicit joins and access removal without restarting or starting voice.
