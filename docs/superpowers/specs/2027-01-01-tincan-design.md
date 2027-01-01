# Tincan: design

Status: approved on 1 January 2027. "Tincan" is a working name, after the two-cans-and-a-string telephone.

## Intent

An open source desktop app that replaces Discord for exactly two people. One conversation, with text, files, voice, video and screen sharing. No servers, channels, friends list or groups.

## Goals

- Voice good enough to use daily, with mute, deafen, push-to-talk and noise suppression.
- Push-to-talk works while another app or game has focus.
- Screen sharing at 1080p or 2160p, 30 or 60 fps, with sound where the OS allows it.
- Video calls.
- Microphone, speaker and camera selection, with volume and input level settings.
- Saved chat history that the server cannot read.
- Images and files in chat.
- Message editing and emoji reactions.
- Auto-update.
- Costs nothing to run for two people.
- Tray, notifications, autostart.
- Installers for Windows, macOS and Linux.

## Not in version 1

Groups, mobile, accounts and passwords, typing indicators, call recording, a light theme. Messages are stored with a member ID, so more people can be added later without changing old data.

## Approaches considered

| Approach | For | Against |
|---|---|---|
| **A. Electron, direct WebRTC, small Cloudflare Worker (proposed)** | Same Chromium media engine on all three systems. Media goes PC to PC, so quality depends on your own connections. | Large install, because it bundles Chromium. |
| B. Tauri instead of Electron | Much smaller install. | Uses each system's own web engine, so WebRTC and screen capture differ per OS and are weakest on Linux. Needs Rust, which is not installed. |
| C. Electron with a media server (SFU) | Groups are easier later. | All video passes through a server and uses its allowance. Extra encryption work. No benefit for two people. |

## Parts

1. **Desktop app**: Electron, TypeScript, React, built with electron-vite and packaged with electron-builder.
2. **Server**: one Cloudflare Worker and one SQLite-backed Durable Object per conversation. It stores encrypted messages and small files, passes call setup messages, and issues short-lived TURN credentials.
3. **Installers**: GitHub Actions builds Windows, macOS and Linux on their own runners.

## Pairing and encryption

- The first person creates the conversation and gets an invite code. The second person pastes it. There are no accounts.
- The code holds a random conversation ID and a random 256-bit secret. The app derives two separate values from the secret: a login token and an encryption key. The server stores only a hash of the login token.
- Messages, file contents, file names and call setup messages are encrypted in the app with AES-GCM. The server sees sizes, times and which member sent something.
- Call setup is encrypted with the shared key, so the server cannot swap the WebRTC fingerprints and listen in.
- The invite code is also the recovery key. Anyone who has it can read the history. If both people lose it, the history is gone.
- Creating a conversation needs a setup key stored as a Worker secret, so strangers cannot use up the account's quota.
- The secret is stored locally with Electron `safeStorage`.

## Calls

- One WebRTC connection, direct when possible. If that fails, it goes through Cloudflare TURN.
- Voice: Opus, with the browser's echo cancellation and a noise suppression switch.
- Microphone modes: voice activation with an adjustable threshold, or push-to-talk.
- Mute stops your microphone. Deafen stops incoming sound and also mutes you. Undeafen restores the earlier mute state.
- Camera and screen share can run at the same time.
- Screen share picker: screen or window, 1080p or 2160p, 30 or 60 fps, sound on or off.
- Hardware encoding is used where Chromium offers it. WebRTC lowers quality by itself when the connection or PC cannot keep up, and the call shows the real resolution and frame rate.
- Estimated upload needed: about 8 to 12 Mbps for 1080p60, and 30 to 40 Mbps for 2160p60.
- Relayed calls are capped at 1080p, because 2160p60 at 40 Mbps uses about 18 GB per hour of the relay allowance.
- Dropped connections reconnect by themselves, for chat and for calls.

## Push-to-talk

- `uiohook-napi` reports key down and key up system-wide. Electron's own global shortcuts do not report key up.
- The hook runs only while a global key is configured. It compares each key with the configured ones and never stores or sends keys.
- Mute and deafen can also have global keys.

## Editing and reactions

- You can edit your own messages. The server checks who wrote the message. Edited messages show "edited", and the old text is not kept.
- Either person can add or remove emoji reactions on any message.
- Edits and reactions are encrypted like messages. Each change gets a sequence number, so a person who was offline receives it on reconnect.

## Auto-update

- Releases are published on the public GitHub repository. The app checks at start and every few hours, downloads in the background, and installs on restart. It never restarts during a call.
- Windows and Linux (AppImage) use `electron-updater`.
- macOS only installs automatic updates for signed apps, and signing needs a paid Apple account. To stay free, the Mac app shows that an update is ready and opens the download page.
- Anyone who controls the GitHub account can ship an update to both PCs, so the account needs two-factor sign-in.

## Cost

Everything runs on free plans: Cloudflare Workers and Durable Objects, Cloudflare TURN, and GitHub Releases and Actions on a public repository.

- The Workers free plan stops serving when a limit is reached. It does not bill.
- TURN is the only part that could bill, above 1,000 GB a month. The apps report how much relayed data they receive, and the Worker stops issuing relay credentials at 900 GB until the next month. Direct calls keep working.
- No paid code signing, domain or app store account.
- The public can download the app, but cannot create conversations on this server without the setup key. A conversation accepts two members.

## Files

- Up to 50 MB: encrypted and saved on the server, so it arrives even if the other person is offline.
- Larger: sent directly between the two PCs while both are online, written straight to disk, with no limit set by the app.
- Saved files share an 800 MB budget, below the free plan's 1 GB limit per Durable Object. When it is full, the oldest files are removed from the server. Messages are kept.
- Received files are never opened automatically.

## Settings

Microphone, speaker and camera pickers. Input volume, live input meter, activation threshold, output volume. Microphone test. Noise suppression. Push-to-talk, mute and deafen keys. Sound effects volume. Start with the system. Show the invite code.

## Look

Two people on one line. The interface has one idea: a string runs between the two names at the top. It hangs slack when there is no call, pulls tight when one starts, and vibrates with the voice of whoever is speaking. Everything else stays quiet. With reduced motion on, the string changes colour and does not vibrate.

```
+--------------------------------------------------+
| You    o~~~~~~~/\/\/\~~~~~~~~o  Friend     [gear] |
|        mute  deafen  camera  screen  leave       |
+--------------------------------------------------+
|                                                  |
|   shared screen or camera, only when in use      |
|                                                  |
+--------------------------------------------------+
| Friend  did you see this                   21:04 |
| You     [image]                            21:05 |
|                                                  |
| Write a message                      attach  send|
+--------------------------------------------------+
```

- Colour means person: mustard `#E0B03A` is you, sky `#7DB2E0` is them, in names, string and speaking state.
- Base: deep teal `#17262B`, raised surface `#20343A`, text `#E6ECEA`, secondary text `#8FA5A6`, leave and errors `#E5645A`.
- One bundled open-licence typeface. Candidate: Familjen Grotesk, once its Turkish characters are checked.
- Left-aligned messages in a single column. No bubbles, sidebar or cards.
- Full keyboard use, visible focus, readable contrast.

## Sound effects

Ring, join, leave, mute, unmute, deafen, undeafen, message, screen share start and stop. All come from one family: a plucked string and a light tap on tin. Try `agy` for generation first. If it cannot make audio, synthesize the sounds in a script, then have Gemini through `agy` listen to several versions of each and help choose.

## Platform limits

| | Windows | macOS | Linux |
|---|---|---|---|
| Push-to-talk in other apps | Yes, except over apps run as administrator | After the user allows it in Privacy settings | X11 yes. Wayland: likely only a mute toggle, no hold-to-talk |
| Screen share sound | Yes | macOS 14.2 or later | Not in version 1 |
| Install warning | Unsigned app warning | Blocked until allowed in Privacy settings; signing needs a paid Apple account | None |
| Auto-update | Yes | Notice and download link | Yes, AppImage |

## Risks to test first

1. System sound capture can include the call itself, so the other person would hear their own voice. Test this before building the screen share UI. If it cannot be excluded, share sound is off by default with a clear note.
2. Whether 2160p60 gets hardware encoding in this Electron version.
3. Push-to-talk over a full-screen game.
4. Whether Cloudflare asks for a payment method before it enables TURN.

## Testing

- Automated: encryption and pairing, mute and deafen state, file size and budget rules, Worker access control, edit permissions, offline sync of edits and reactions, relay cutoff.
- Two app instances on this PC with separate profiles: chat, offline delivery, call, mute, deafen, video, screen share, large file, editing, reactions, reconnect.
- Auto-update on Windows: install an older version and update it to a newer one.
- macOS and Linux: GitHub Actions can build and start the app. Real microphone, permission and push-to-talk checks need a person on those systems.

## Needs the user

- Sign in to Cloudflare for deployment and choose the setup key.
- Approve creating a public GitHub repository. Until then, everything stays local.

## Builder's calls

Worker name, database layout, component structure, reconnect timing and the MIT licence.
