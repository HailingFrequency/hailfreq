// Only these local strings may cross the voice boundary into the Lounge.
// Never display a remote error body, token, room ID, or signaling URL.
const messages = {
  session: "Voice session unavailable. Check your account and sign in again if needed.",
  denied: "Voice access denied. Check that you joined the net and voice room. Ask the owner to check your Connect permission.",
  limited: "Too many voice requests. Wait a moment before trying again.",
  service: "Could not confirm voice access. Check your connection or ask the admin to check the voice service.",
  key: "Encrypted voice isn’t ready. If it persists, ask the net manager to run Finish voice setup in Channel guide → Invite to net.",
  connection: "Voice access confirmed, but the call couldn’t connect. Check your network and try again.",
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
    : "Voice unavailable. Check your connection and invitation, then try again.";
}
