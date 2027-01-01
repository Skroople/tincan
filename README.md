# Tincan

Chat, voice, video and screen sharing for exactly two people. No accounts, no servers to browse, no groups.

![A conversation in Tincan](docs/screenshot.png)

- Voice calls with mute, deafen, noise reduction, and voice activation or push-to-talk
- Push-to-talk, mute and deafen keys that work while another app or game is in front
- Screen sharing at 1080p or 2160p, 30 or 60 fps, with computer sound on Windows and macOS
- Video calls
- Messages with editing and emoji reactions, saved and end-to-end encrypted
- Your own name colour, which the other person sees too
- Pictures and files. Up to 50 MB is saved on the server; larger files go straight to the other computer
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

## Set up your server

One of the two people does this once. You need [Node.js](https://nodejs.org) and a free [Cloudflare](https://dash.cloudflare.com/sign-up) account.

```sh
git clone https://github.com/Skroople/tincan
cd tincan
npm install
npx wrangler login
npm run deploy
npx wrangler secret put SETUP_KEY -c server/wrangler.jsonc
```

`npm run deploy` prints the address of your server, such as `tincan.yourname.workers.dev`. For `SETUP_KEY`, enter a long random password. Only someone who knows it can create conversations on your server.

Then open Tincan, type your name, choose **Start a conversation**, and enter the address and the setup key. Send the invite code to the other person privately.

### Relay for strict networks (optional)

Calls go straight between the two computers. Some networks block that. A relay fixes it:

1. In the Cloudflare dashboard, open Realtime, then TURN, and create a key.
2. Run `npx wrangler secret put TURN_KEY_ID -c server/wrangler.jsonc` and enter the key's ID.
3. Run `npx wrangler secret put TURN_KEY_TOKEN -c server/wrangler.jsonc` and enter its token.

Cloudflare includes 1,000 GB of relay traffic a month and bills beyond that. Tincan stops using the relay at 900 GB, counted per conversation. Relayed screen sharing is capped at 1080p.

## Privacy

- Messages, files, file names and call setup are encrypted on your computer. The server sees only sizes, times and which of the two people sent something.
- The invite code holds the key. Anyone who has it can read the conversation. If both of you lose it, the history cannot be recovered.
- Saved files share 800 MB. When that is full, the oldest files are removed from the server. Messages stay.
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
```

Set `TINCAN_PROFILE=second` to run a second copy of the app beside the first. `npm run sounds` rebuilds the sound effects.

To release, raise `version` in `package.json` and push a tag such as `v0.2.0`.

## License

MIT
