// Only these local strings may cross the voice boundary into the Lounge.
// Never display a remote error body, token, room ID, or signaling URL.
const messages = {
  session: "Voice session unavailable. Check your account and sign in again if needed.",
  net: "Net membership not confirmed. Join the category in Browse channels or ask the manager for access.",
  netInvite: "Net invitation pending. Accept the net in Lounge → Invitations, then try again.",
  channel: "Voice channel membership not confirmed. Join it in Browse channels or ask the manager for access.",
  channelInvite: "Voice channel invitation pending. Accept the channel in Lounge → Invitations, then try again.",
  route: "Can’t confirm voice access in the selected category. Wait for sync and select the channel again.",
  membership: "The voice service couldn’t confirm room membership. Wait for sync, then check access with the manager.",
  policy: "Voice access denied by server policy. Ask the owner to check your Connect permission for this channel.",
  denied: "Voice access denied. Ask the owner to check membership and Connect permission.",
  limited: "Too many voice requests. Wait a moment before trying again.",
  service: "Could not confirm voice access. Check your connection or ask the admin to check the voice service.",
  roomEncryption: "Can’t confirm room encryption. Wait for sync. If this continues, ask the owner to check room encryption.",
  keySync: "Can’t read the voice key yet. Wait for encrypted messages to sync and try again. If it persists, ask the manager to check voice access.",
  key: "No voice key found in recent messages. Wait for sync, then ask the manager to run Finish voice setup in Invite to net.",
  channelKey: "No voice key found in recent messages. Wait for sync, then ask the manager to check voice access. Owner: check Server settings → Channels → Voice setup.",
  encryption: "Couldn’t start voice encryption on this device. Restart the app and try again.",
  connection: "Couldn’t connect to the voice relay. Check your network and try again. If it persists, ask the admin to check the relay.",
  station: "Leave the ship radio station before joining a community voice channel.",
} as const;

export class VoiceJoinError extends Error {
  constructor(readonly stage: keyof typeof messages) {
    super(messages[stage]);
  }
}

export function voiceJoinNotice(error: unknown): string {
  return error instanceof VoiceJoinError
    ? messages[error.stage]
    : "Voice unavailable. Check your connection and try again.";
}
