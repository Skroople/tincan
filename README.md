# Tincan

Chat, voice, video and screen sharing for two people, and groups of up to six. No accounts and no servers to browse.

![A conversation in Tincan](docs/screenshot.png)

- Voice calls with mute, deafen, noise reduction, and voice activation or push-to-talk
- Push-to-talk, mute and deafen keys that work while another app or game is in front
- Screen sharing at 720p, 1080p, 1440p or 2160p, each at 30 or 60 fps, with computer sound on Windows and macOS
- Video calls
- Messages with replies, mentions, editing, deleting and emoji reactions, saved and end-to-end encrypted
- Search through the whole history
- Your own name colour, which the other person sees too
- Pictures and files. Up to 50 MB is saved on the server; larger files go straight to the other computer
- Groups of up to six, hosted by the computer of one of you (beta), with chat, files, voice calls, cameras and screen sharing
- Runs on free plans

## Install

Download the file for your system from [Releases](https://github.com/Skroople/tincan/releases/latest).

| System | File | First start |
|---|---|---|
| Windows | `.exe` | The app is not signed, so SmartScreen may warn. Choose "More info", then "Run anyway". |
| macOS | `arm64.dmg` for Apple silicon, `x64.dmg` for Intel | Open it once, then allow it in System Settings, Privacy & Security. |
| Linux | `.AppImage` | Make it executable, then run it. |

The Windows setup lets you choose desktop and Start menu shortcuts, and whether Tincan starts when you sign in. On every system you can change startup later under Settings, App.

Windows and Linux update by themselves. On macOS the app tells you when a new version is out.

## Groups (beta)

Choose **Start a group**, type a name, and send your friends the code. There is nothing to set up.

- **One computer hosts.** Members can connect while Tincan is open on it, also in the tray. If the host leaves, anyone else in the group can press **Host on this PC**. Everyone keeps a full copy of the messages.
- **Voice calls** go through the host's computer. Start one or join one at any time. The call goes on when the host leaves it, and ends when the host's Tincan quits. Everyone in the call and the host need Tincan 0.5.0 or newer.
- **Cameras and one shared screen** go through the host's computer too, so they need its upload: a 1080p60 screen for five viewers uses up to 60 Mbps. The host can set a limit in the group's settings. Who has a slow connection gets a smaller picture. Everyone who wants to see and the host need Tincan 0.6.0 or newer.
- **Members can see each other's IP address**, because the computers connect directly. Invite only people you know.
- **Some networks cannot connect**, mostly mobile networks and some companies and schools. Then let someone on another network host.
- **The person who started the group** has the invite code and can remove people. Removing someone changes the code.
- **Pictures** up to 10 MB are copied to everyone. Other files, up to 2 GB each, are loaded when somebody saves them. Group files use up to 10 GB on each computer, then the oldest are removed there. Messages stay.

Members find each other through a small meeting point, a Cloudflare Worker that passes on encrypted introductions and stores nothing. The app uses the one of this project. To use your own, set up a server as below and choose **More options**, **Group with another meeting point**. To switch groups off for everyone who uses your server, set `GROUPS` to `off` in `server/wrangler.jsonc` and deploy again. Two-person conversations stay on.

## Set up a server for two

A two-person conversation has calls, and keeps its messages on your own server, so neither computer has to be on. One of the two people sets it up once. You need [Node.js](https://nodejs.org) and a free [Cloudflare](https://dash.cloudflare.com/sign-up) account.

```sh
git clone https://github.com/Skroople/tincan
cd tincan
npm install
npx wrangler login
npm run deploy
npx wrangler secret put SETUP_KEY -c server/wrangler.jsonc
```

`npm run deploy` prints the address of your server, such as `tincan.yourname.workers.dev`. For `SETUP_KEY`, enter a long random password. Only someone who knows it can create conversations on your server.

Then open Tincan, type your name, choose **More options**, **Start a two-person conversation**, and enter the address and the setup key. Send the invite code to the other person privately.

### Relay for strict networks (optional)

Calls go straight between the two computers. Some networks block that. A relay fixes it:

1. In the Cloudflare dashboard, open Realtime, then TURN, and create a key.
2. Run `npx wrangler secret put TURN_KEY_ID -c server/wrangler.jsonc` and enter the key's ID.
3. Run `npx wrangler secret put TURN_KEY_TOKEN -c server/wrangler.jsonc` and enter its token.

Cloudflare includes 1,000 GB of relay traffic a month and bills beyond that. Tincan stops using the relay at 900 GB, counted per conversation. Relayed screen sharing is capped at 1080p.

## Privacy

In a two-person conversation:

- Messages, files, file names and call setup are encrypted on your computer. The server sees only sizes, times and which of the two people sent something.
- The invite code holds the key. Anyone who has it can read the conversation. If both of you lose it, the history cannot be recovered.
- Saved files share 800 MB. When that is full, the oldest files are removed from the server. Messages stay.

In a group:

- Messages and files travel between the members' computers, encrypted. The meeting point sees IP addresses, times and a random group number, but no names, messages or files.
- Voices are encrypted on the way to the host's computer and again from there to each listener. The host's computer passes them on and could listen in, so the host should be someone you trust.
- Every message is signed, so the host cannot change or invent what someone else wrote.
- On your disk, texts, names, files and keys are encrypted. Times, sizes and random numbers are not.

On your computer:

- While a global key is set, the app receives every key press on the system in order to recognise yours. It compares each one and keeps none. The code is in [`src/main/hotkeys.ts`](src/main/hotkeys.ts).

## Known limits

- **Linux:** screen sharing has no sound. On Wayland there is no push-to-talk, only mute and deafen keys.
- **Windows:** global keys do not work while an app running as administrator is in front.
- **macOS:** computer sound needs macOS 14.2 or later. Push-to-talk needs permission under Accessibility, and macOS may ask again after an update.
- 2160p at 60 fps needs roughly 40 Mbps of upload and a graphics card that encodes H.265.

## Develop

```sh
echo SETUP_KEY=test > server/.dev.vars
npm run server   # local server on http://localhost:8787
npm run dev      # the app
npm test
npm run check
npm run build && node scripts/groups.mjs   # up to six real copies of the app in a group
```

Set `TINCAN_PROFILE=second` to run a second copy of the app beside the first. `npm run sounds` rebuilds the sound effects.

To release, raise `version` in `package.json` and push a tag such as `v0.2.0`.

## License

MIT
