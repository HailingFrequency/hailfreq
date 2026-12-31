# Set up a community

These steps use the **v0.4.0-alpha.3 desktop source** and the [matching development bridge](../../server/bridge/README.md), not the standalone `kit-v0.3.1` archive. On a fresh bridge, the operator must opt in to the [approval module](../../server/bridge/README.md#optional-account-requests-single-process-bridge-only) before community setup is available.

Check the server address as well as the name. A local nickname or theme does not authenticate a server. To appoint the first owner, a homeserver administrator clicks the server name above the channels, selects **Server settings → Choose a community owner** and confirms the owner's full Matrix ID. Ownership does not grant server administrator rights.

## Start small

1. As owner, open **Server settings → Community setup**. Pick a starting template or start from scratch. Give the community a name, a short welcome and an optional prompt for choosing interests. The welcome and prompt are visible to enrolled accounts. Do not put private invitation links in either.
2. Choose **Simple** for no levels, **Hierarchical** to enter levels highest first, or **Custom** to create roles by hand later. Starter levels are unassigned and grant no administration. Templates do not create rooms or publish content. Existing custom roles disable bulk rank creation. Use **Community roles** to review them individually.
3. Choose Lounge shortcuts. For example a book club might keep events and turn off the hangar and fleet links. These are presentation controls, not access restrictions. Choose **Review setup → Save community**.
4. If you have no managed rooms yet, open **Server settings → Channel settings → Create**. Add a category and then a text or voice channel, or bring an existing net under management.
5. For existing local accounts, open **Role assignments**, check the full account ID and choose **Add to community** before editing roles. Registration, enrollment, role assignment, room membership and microphone activation are separate decisions.

## Roles, access and onboarding

Membership is a single level. Supplementary roles are independent interests or responsibilities. Vanity badges are decorative. Previously unclassified roles continue to work as before. The built-in Member, Recruit and Guest invitation labels are not membership levels for channel rules. Use distinct names such as Regular and Newcomer. A title like Manager does not itself grant any administrative permissions.

In **Role assignments**, search for **Starter label** or **No channel role**. Check the full account ID, open **Edit roles**, select the real access role, and use **Review changes**. Check both gains and losses before confirming. If a person can view a room but it is invite-only, changing their role may not be necessary.

Use self-service for interests and badges, not for access-bearing roles. Use the community prompt to ask a question such as “Which topics interest you?” and provide suitable self-selectable roles. Members make their own choices; opening the list never assigns a role. Use owner-managed supplementary roles for restricted departments.

In **Permissions**, select the right category or independent channel. Check existing View rules and member exceptions before setting a minimum level or requiring any/all supplementary roles. Requirements further restrict View, not replace a default denial with a grant. A synchronized child inherits its category. An independent child still requires access to its parent. Review real member access and save. Listing eligible rooms in Channel settings is a separate action. Test with an ordinary enrolled account: the owner bypasses ordinary restrictions. Losing access can remove existing room memberships and invitations. A promotion does not automatically join a room or start a call.

## Welcome members without a five-room limit

Use one community invitation per person and let people choose rooms. A direct invitation to a category and four channels uses five invitations for one person, even if they join immediately. That can exhaust the homeserver's invitation budget. Listing a channel is different: it lets eligible people find it without sending a batch of invitations.

1. As owner, open **Channel settings → Channels → New member preview**. **Starter label only** models a new enrollee without custom roles or personal exceptions. A role preview models just that role. Counts are for active channels across the server, not categories or actual joins.
2. For a blocked channel, check **Permissions** on the parent and child. If it should be restricted, grant View to the intended channel role and assign that role explicitly under **Role assignments**. Do not open a private team to everyone just to fix one person's access.
3. Pick a category. Draft its eligible listings, or check only the channels you want. Inspect **Preview changes** and the audience before **Save changes**. Listing includes the parent. It does not grant View, and the preview role does not limit who can discover the listed channels. Leave private areas unchecked.
4. Ask a **homeserver administrator** to open **Server settings → Invite links** while account requests are enabled. Keep **Require administrator approval** checked and **Optional direct invitations** on **Community only**. Use direct invitations only for deliberate exceptions. Anyone with the link can preview the included room names.
5. New members request an account with the link and sign in after approval and activation. Existing users sign in first and use **Server settings → Community invitations** to request access. Once enrolled, open **Browse channels**. **Join both** adds only the parent and selected room, without connecting audio.
6. Verify with a non-owner account. For a delayed sidebar, wait for the displayed cooldown or refresh when offered. Zero eligible channels can mean missing enrollment, a blocked parent or no listings; an empty sidebar alone does not distinguish them.

## Themes and hosting

- [Make a theme](themes/README.md) — offline packs, palettes and safety boundaries.
- [Prepare a private installation](hosting.md) — validate a separate deployment offline and optionally save a new configuration file without starting services.

Older bridges do not support community setup, role types or combined requirements. Do not reimport an existing community as a workaround. Keep a compatible desktop available and plan any server upgrade separately.

**Important:** Layout v1 exports cannot preserve typed roles or compound requirements and will be refused rather than dropping those restrictions. Before changing an existing server, require a verified full pre-upgrade backup. Do not downgrade the bridge alone: restore the matching pre-upgrade data and software together, or repair forward. Read [compatibility and recovery](../../server/bridge/README.md#compatibility-and-recovery--read-before-upgrading) before planning a change.
