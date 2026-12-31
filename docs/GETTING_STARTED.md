# Your first radio check

This guide is for the [desktop v0.3.0 download](https://github.com/HailingFrequency/hailfreq/releases/tag/v0.3.0). You'll need a community server address and an account. A *net* is a radio channel. Start with one net and a friend who can answer you.

**Seeing Talk and Listen instead of Monitor?** You're using the development [Lounge](../client/radio/matrix/README.md#first-login-in-the-lounge). Its controls and invitations are different.

## Find a server

Ask the person who invited you for the server domain, how to sign in and which net to join. Keep private invitations out of GitHub issues. If you're setting up a server for your group, use the [server kit guide](../server/README.md) instead.

To volunteer for the project test server, [request access](https://github.com/HailingFrequency/hailfreq/issues/new?template=access-request.yml). The request is public. Test access is by invitation, availability can vary and test data may be cleared between test cycles. Use it only for information you can afford to lose.

## Install the desktop app

Download the file for your system from the [v0.3.0 release](https://github.com/HailingFrequency/hailfreq/releases/tag/v0.3.0). The installers are unsigned. Check the download source and compare the file's SHA-256 with the value GitHub lists for that asset. If they differ, don't run the file.

### Windows

Download `Hailfreq-0.3.0-x64.exe`. In PowerShell, from the download folder:

```powershell
Get-FileHash -Algorithm SHA256 .\Hailfreq-0.3.0-x64.exe
```

Open the verified installer if you trust its source. Windows SmartScreen may warn about the unsigned app. If your computer is managed, follow your organization's software policy.

### Linux

Download `Hailfreq-0.3.0-x86_64.AppImage`. In the download folder, check the file:

```bash
sha256sum Hailfreq-0.3.0-x86_64.AppImage
```

Once you've verified the download, make it executable and start the app:

```bash
chmod +x Hailfreq-0.3.0-x86_64.AppImage
./Hailfreq-0.3.0-x86_64.AppImage
```

## Sign in and save your key

1. Enter your community's domain in **Server URL**. The **Display label** is how you'll recognize it in your sidebar. Choose **Add server**.
2. Use **Sign in with CitizenID** if your server offers it, or enter your local username and password and choose **Sign in**.
3. When you see **Save your Recovery Key**, store it privately, for example in a password manager. Confirm you've saved it, then choose **Continue to Hailfreq**. Keep a separate key for each server.
4. In the audio wizard, check that the mic meter responds to your voice and you can hear the test tone. Consider starting with headphones and push-to-talk. Check the mode and key on the net itself before you speak.

A Recovery Key helps restore encrypted history from a backup on a new device. It doesn't reset your password. Keep your old device signed in until you've checked access on the new one. Never give anyone the key, including an administrator or someone offering support.

## Talk to your group

![Example desktop net panel. Scouts and Mining crew are monitored with separate Hold keys. Haulers is not monitored.](images/desktop-nets-v0.3.0.png)

*Example using the v0.3.0 controls and fictional nets. F8 and F9 are choices for this example, not defaults.*

1. Find the net your group named. Select **Hold** before assigning a key. Changing modes clears the previous key.
2. Use **Click to set** or click the existing binding and press an unused key. Choose **Monitor**. The button changes to **Monitoring** when you've joined the audio.
3. Hold your key, say “Radio check,” then release. Ask your friend to repeat what they heard. Confirm that you hear their reply and that they stop hearing you when you release the key.
4. To stop listening to that net, choose **Monitoring** again. Check any other nets you're monitoring separately.

Once that works, try a second net with a different key. In the example, you can listen to both groups and hold F9 to answer the mining crew. The scouts have higher priority, so the crew audio gets quieter when a scout speaks.

| Mode | When your microphone transmits |
| --- | --- |
| Hold | While you hold the assigned key. |
| Tap | From the first press until you press the key again. |
| Voice | Automatically when sound crosses your threshold. Background noise can trigger it. |

Global shortcuts can work outside the app. On Wayland, v0.3.0 can't reliably restrict push-to-talk to a focused game. Use a key you won't type into another window.

## If something doesn't work

| What you see | What to check |
| --- | --- |
| The server doesn't appear | Confirm the domain with your organizer. A server address and a private invitation are different. |
| **No nets yet** | Confirm you're on the right server and ask the organizer whether your account belongs to the net. Creating another net won't connect you to theirs. |
| You can hear them but they can't hear you | Check the hardware mute switch, OS microphone permission, and the mode and key on that net. Look for a shortcut error. |
| You can't hear them | Check the output device and the volume slider for the monitored net. Have the other person confirm the destination they're using. |
| Audio is doubled | Check whether two people are relaying the same nets. Agree on a single bridge operator. |

## Send feedback

For a [bug report](https://github.com/HailingFrequency/hailfreq/issues/new?template=bug.yml), include the version, operating system, what you did and what each person heard. Use the [feedback form](https://github.com/HailingFrequency/hailfreq/issues/new?template=feedback.yml) for confusing steps or the [feature form](https://github.com/HailingFrequency/hailfreq/issues/new?template=feature.yml) for new ideas.

Issues are public. Leave out private room names, account details, invitation links, keys, raw logs and unredacted screenshots. Send security concerns through the [private reporting channel](../SECURITY.md).
