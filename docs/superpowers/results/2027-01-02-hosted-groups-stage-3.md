# Hosted groups, stage 3: results

Voice calls for groups of up to six. Measured on 2 January 2027 on one Windows 11 PC (Ryzen 7 5800X3D) with a local server, using `node scripts/groups.mjs`. Six copies of the app ran side by side with hidden windows, and each had its own tone as its microphone. So these numbers show that it works, not how it is over the internet.

| Check | Limit | Result |
|---|---|---|
| A person joins a call | 2 s | 0.4 to 0.5 s |
| Everyone hears exactly the other five | 2 s after joining | 0.7 s |
| The processor time of the host's app, 6 people talking | 5% | 2.7 to 3.1% |
| A muted person is silent for the others | 0.5 s | 0.43 s, which includes up to 0.25 s of the tone's own rhythm |
| What the others lose when the host leaves only the call | 0.5 s | 0 to 0.14 s |
| A 300 MB file is sent during the call | less than 1% of the voice made up | 0.00%, the file took 27 s |
| A guest has no network for 8 s | back by themselves | 0.7 s after the network |
| A guest has no network for about 13 s, until the app shows "Reconnecting" | back by themselves | 1.4 s after the network |
| 10 minutes with 6 people | nobody drops out, less than 50 MB more memory on the host | nobody dropped out, 9 MB more |
| The host quits, another person hosts | a new call works | yes |

Also checked with real copies of the app:

- The outline around the person who talks, mute and deafen by button and by key, and the call bar beside another chat.
- A person is only ever in one call. Joining a group call ends a two-person call and the other way round, and only one microphone is open.
- The host's computer stays awake while it carries a call. Quitting and **Stop hosting** ask first, and an update does not restart the app during a call.
- With 0.4.1 as the host, guests see "Calls work after the host updates Tincan." and chat goes on. With 0.4.1 as a guest, chat goes on and the others can call each other.
- Calls, chat and screen sharing between two people still work. Sharing was measured at 480p, 720p, 1080p, 1440p and 2160p with 30 and 60 frames per second.

## Found and fixed on the way

- Joining took 3 s, because the app waited for network adapters without internet. It now stops waiting 0.2 s after it knows a public address.
- When the host quit, some guests noticed it only after 5 s, now all after 0.1 s. They were still waiting for an answer from the host that had just left. Version 0.4.1 has the same fault.

## Not tested

- Real homes, real networks and real microphones in a group call.
- macOS and Linux with more than the automatic start test.
- A slower processor as the host.
- Sharing a 2160p screen in full size, because the monitor here has 1440 lines.

The host needs about 280 MB more memory while it passes on a 300 MB file in a hidden window. Version 0.4.1 needs the same there. Stage 2 measured 150 MB with a visible window.
