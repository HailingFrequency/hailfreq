# First call with Hailing Frequency v0.4.0-alpha.3

Use two test accounts on a community you trust. No game is required. If you see **Monitor** rather than **Talk** and **Listen**, follow the [v0.3.0 guide](GETTING_STARTED.md) instead.

## Before you start

- Confirm you have the same desktop build. The [development bridge](../server/bridge/README.md) from this revision supports the new community settings. The old kit is not a substitute. For a fresh community, see [owner setup](community/README.md).
- Compare the SHA-256 with the value supplied separately by your organizer. Use `Get-FileHash` in PowerShell or `sha256sum` on Linux. Local builds are unsigned. Stop on a mismatch or a security block. On Windows extract the entire ZIP and start `Hailfreq.exe` from that folder. On Linux make the AppImage executable and start it as your desktop user.
- Use tray **Quit** before switching builds. Closing the window only hides it. Use a separate OS test account to isolate a new install. Don't clear an existing profile or reset encryption to fix a sign-in problem.

## Join the group

1. If your session reopens, keep it. Otherwise paste the private invitation into the server field and verify the domain. For new accounts, check the lowercase login ID and display name before submitting. Your registration may need approval. Keep the receipt private and share only the short reference with the organizer. Already have an account? Sign in instead of registering again.
2. Store any new recovery key privately. Check your mic and headphones in audio setup. Once you're a community member, open **Browse channels** in the Lounge. **Join both** adds the category and the room you selected. Accept direct invitations separately. Joining a room doesn't connect voice or start the mic.
3. Send a message and confirm you get a reply. If **Browse channels** is missing, ask the owner to check your enrollment. For a missing room, ask them to check the [category, room permissions and listings](community/README.md#welcome-members-without-a-five-room-limit).

**Owner:** Keep the Lounge open and stay out of calls while new members join. Your client can prepare encrypted voice when it sees a new join and verifies access. If you were offline or a member still can't hear the call, check [voice setup and recovery](../client/radio/matrix/README.md#community-setup) before creating another room or sending more invitations.

## Set up voice

Open the bottom-left gear → **Voice & Audio** in Personal settings. **Audio devices** chooses your microphone and output. Use headphones and select **Test microphone** to hear a short local sample of the processed mic. It doesn't send anything to a room or simulate network quality.

- **Hold to talk**: capture a PTT key and hold it while speaking. **Toggle to talk**: press once to start and again to stop. Choose separate mute and deafen keys. Deafen also mutes the microphone. Undeafening leaves you muted.
- **Voice activation**: automatic sensitivity adapts to background sound. Turn it off to set the threshold. A lower (more negative) number picks up quieter sounds. Test with the fan running and pause between phrases.
- **Open mic**: unmuting sends everything until you mute or leave, even between words. Check your destination first. Every new Talk room starts muted.
- **Standard** requests built-in noise suppression. **Enhanced (RNNoise)** adds the local fan filter. **Off** disables suppression; echo cancellation and automatic gain are separate. Compare quiet speech before deciding. A filter failure stops the mic instead of broadcasting an unfiltered fallback.

Choose **Save voice settings**. The defaults follow your Talk selection. To make an exception, choose **Talk** first and open the mode control above the microphone in the dock. Check **Override defaults** for that room. Remove the check and save to follow your defaults again. Settings are local to this desktop profile, not published to the community.

### Using shortcuts outside Hailfreq

Test with Hailfreq focused first. Shortcuts pause while editing text or changing settings. To use them from another app, choose **Enable global** in the Lounge dock. On Windows use an unused key, chord or supported mouse side button. On Linux, approve the desktop shortcut picker and confirm the actual assignments. Your desktop must support the GlobalShortcuts portal. A background key can transmit while another app has focus. If you require a specific game to have focus, don't disable the focus restriction to bypass a warning. Wayland cannot verify the focused app; use the on-screen button instead. Ship radio has its own crew and orders shortcuts.

## Test both directions

Ideally, use one Windows 11 computer and one Linux computer on different networks, both with headsets.

1. Start in **Hold to talk** mode. Choose **Talk** on the same voice room. Confirm you start muted. Unmute, then press **Hold to talk** and read a short phrase. Release the button. Your partner should hear the phrase and then silence. Switch roles.
2. Check the meter above the button. Green means the app detected microphone input and outgoing encrypted packets. Only your partner can confirm the sound arrived. Hover or focus the meter for details.
3. Choose **Listen** on a second room. Confirm it doesn't move your Talk destination. If someone is speaking on a higher-priority channel, the other room should get quieter. Disconnect from the higher-priority channel. The other room should return to its normal volume unless another higher-priority speaker is still active.
4. Leave the call. Close and reopen the window, then use tray **Quit** and relaunch. Confirm your session still works, you can read the previous message and your mic doesn't start transmitting on its own. Repeat the call after a restart.

## Report a problem

Record the build, OS, step, which direction failed and any sanitized warning. Don't post invitations, addresses, recovery keys, account IDs, raw logs or private screenshots. [Report a bug](https://github.com/HailingFrequency/hailfreq/issues/new?template=bug.yml) or [report security issues privately](../SECURITY.md).

Native Windows behavior and internet voice still need real-world testing. Lounge screen sharing isn't included. Ship radio is experimental. Read its [trust boundaries](../client/radio/matrix/README.md#trust-boundaries) before trying it.
