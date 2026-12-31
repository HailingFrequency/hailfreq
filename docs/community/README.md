# Set up a community

A community has a name and a server address. Check both. A local nickname or theme does not authenticate a server. A home server administrator chooses the first community owner explicitly. The owner can then customize the community without receiving server administrator rights.

## Start small

1. Open the server name above the channels → **Server settings → Community setup** on the matching bridge. Pick a starting template or start from scratch. Give the community a name, a short welcome and an optional prompt for choosing interests. The welcome and prompt are visible to enrolled accounts. Do not put private invitation links in either.
2. On a fresh community, keep it simple, choose **Hierarchical** and enter levels highest first, or create roles by hand. Starter levels are unassigned and grant no administration. Templates do not create rooms or publish content. Existing custom roles disable bulk rank creation. Use **Community roles** to review them individually.
3. Choose Lounge shortcuts. For example a book club might keep events and turn off the hangar and fleet links. These are presentation controls, not access restrictions. Review the draft and save once.
4. Use **Role assignments** to check the full account ID, explicitly enroll existing local players, and then edit roles. Registration, enrollment, role assignment, room membership and microphone activation are separate decisions.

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
4. In **Invite links**, leave **Optional direct invitations** on **Community only**. The recipient signs in after approval and uses **Browse channels**. **Join both** adds only the parent and selected room, without connecting audio. Joining can still be rate limited; respect the cooldown. Use the optional direct invitations only for deliberate exceptions. Anyone with a direct link can see its included room names.
5. Verify with a non-owner account. For a delayed sidebar, wait for the displayed cooldown or refresh when offered. Zero eligible channels can mean missing enrollment, a blocked parent or no listings; an empty sidebar alone does not distinguish them.

## Themes and hosting

- [Make a theme](themes/README.md) — offline packs, palettes and safety boundaries.
- [Prepare a private installation](hosting.md) — dry run only, separate deployments, no hosted service required.

Older bridges do not support community setup, role types or combined requirements. Do not reimport an existing community as a workaround. Keep a compatible desktop available and plan any server upgrade separately.

**Important:** Layout v1 exports cannot preserve typed roles or compound requirements and will be refused rather than dropping those restrictions. Before changing an existing server, require a verified full pre-upgrade backup. Do not downgrade the bridge alone: restore the matching pre-upgrade data and software together, or repair forward. Read the compatibility section of `server/bridge/README.md` before planning a change.
