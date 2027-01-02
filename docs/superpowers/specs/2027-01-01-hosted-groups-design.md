# Hosted groups: design

Status: approved on 1 January 2027. Stage 1 is done: all five tests passed, see `docs/superpowers/results/2027-01-01-hosted-groups-stage-1.md`. The relay exists in `helper/`, and nothing in the app uses it yet.

## What and why

Anyone can download Tincan, press **Host on this PC**, and call up to 5 friends. The host's PC carries the calls, messages and files, so nobody pays for a server or needs a Cloudflare account.

The two-person chat stays exactly as it is. A group is a second kind of chat.

## Goals

- Groups of up to 6 people, all of whom can be in the call at once.
- Voice, cameras, one shared screen with sound, messages, edits, reactions and files.
- No account, router setup or payment for anyone.
- Chat history survives the host being offline, because every PC keeps a copy.
- The server that helps PCs find each other cannot read anything and stores nothing.

## Not in this version

- Groups larger than 6, several channels, or roles other than creator and member.
- Two shared screens at once.
- 2160p sharing in groups. At 40 Mbps per viewer, the host would need 200 Mbps of upload.
- Keeping a call alive when the host leaves.
- A relay for networks that block direct connections (see "Costs").
- Phones and browsers.

## Approaches considered

### Who carries the calls

| Approach | For | Against |
|---|---|---|
| **The host's PC (your choice)** | Free, no account. Guests upload everything once. | Depends on the host's upload speed and on the host being online. |
| Everyone sends to everyone | No host needed. | Each person uploads up to 5 copies. All 15 pairs of PCs must be able to connect. |
| Cloudflare relay | No load on any PC. | 1,000 GB a month is free, then it bills. Each group would need its own account. |

### How the host's PC passes on video

| Approach | For | Against |
|---|---|---|
| **A small helper program inside Tincan, built with Pion (proposed)** | Passes video on without re-encoding it. Finds a way through home routers. Free (MIT), and works on all three systems. | Written in Go, a second language in the project. Adds a program to each installer. |
| Tincan's own window | No new program. | Chromium decodes and re-encodes the video for every viewer, which is heavy on a PC that is also running a game. |
| mediasoup | Widely used and runs from Node. | Needs open ports on the host's router, so most people could not host. |

## How it works

```
                 meeting point (Cloudflare)
                 only helps PCs find each other
                     .       .       .
                    .        .        .
   guest ------------------ HOST ------------------ guest
   guest ------------------  PC  ------------------ guest
                             |
                           guest
        voice, video, screen, messages and files
```

1. The creator names the group and gets an invite code. The group is hosted on their PC.
2. Friends paste the code. Each PC asks the meeting point for the host, then connects straight to it.
3. Once connected, a guest's PC leaves the meeting point. It returns only when it has no host. If Cloudflare goes down, a running call continues.

### Hosting

- One person hosts at a time. Everyone sees who.
- The creator's PC starts hosting when Tincan opens there, unless someone else already is. A setting turns this off.
- When nobody is hosting, the others see **Host on this PC**. Nothing starts hosting on a guest's PC by itself.
- Hosting does not move by itself: if the creator comes back while someone else hosts, they join as a guest.
- If two PCs end up hosting at the same moment, everyone follows the creator, or otherwise the member with the lowest ID.
- During a call, the host's PC does not go to sleep. Quitting Tincan while hosting a call asks first and says how many people it will cut off.
- If the host disappears, the call ends with "{name} stopped hosting". After someone else hosts, people join again.

### People and permission

- Each PC makes its own signing key for each group. That key is the person's identity, so there are still no accounts.
- The creator signs the member list. Host and guests connect only to PCs on that list.
- Every message, edit and reaction is signed by its author. Not even the host can change what someone else wrote.
- The invite code holds the group's address, the creator's public key and a joining secret. The secret proves to the creator's PC that a newcomer was invited, and the key proves to the newcomer that they reached the right PC.
- A new person is added by the creator's PC, so **joining for the first time works only while the creator is hosting**. After that, any host will do.
- The creator can remove someone. The invite code then changes, and every PC that has the new member list refuses them. A PC that was offline at the time gets the new list when it next connects. The removed person keeps the messages already on their PC.
- New members receive the earlier messages.
- If the creator's PC is lost, the group still works, but nobody can be added or removed. The fix is a new group.

### Messages

- Every PC keeps the whole conversation, encrypted on disk with a key held by the system's secure storage.
- On connecting, the guest and host compare what they have and fill in what is missing, in both directions. This works whoever hosts.
- If an item differs, the newest version signed by its author wins.
- A message written while nobody is hosting shows as waiting, and is sent when a host appears.

### Files

- Up to 2 GB each, sent through the host's PC.
- Pictures up to 10 MB are copied to everyone, so they always show.
- Other files stay with the sender and with the PC that was hosting. They can be downloaded while one of those two is hosting or connected.
- Group files may use 10 GB on each PC, which can be changed in Settings. The oldest go first. Messages are never removed.
- Received files are never opened automatically.

### Calls

- A group call is a room, so nobody has to answer. The first person presses **Start call**. The others get a sound, a notification and a **Join call** button.
- Mute, deafen, push-to-talk, input settings and sound effects work as they do now.
- One person shares a screen at a time. Others see who is sharing and cannot start until they stop.
- Screen sharing is up to 1080p60, with sound where the system allows it.

### Quality

Each PC sends its camera and screen in two sizes. The helper program picks the size for each viewer by measuring the connections, so one slow guest does not lower the quality for everyone. Voice always goes first.

Estimated host upload with 6 people in the call:

| Use | Host is sharing | A guest is sharing |
|---|---|---|
| Voice only | 2 Mbps | 2 Mbps |
| All 6 cameras in the small size (360p) | 13 Mbps | 13 Mbps |
| Screen at 720p30 | 15 Mbps | 12 Mbps |
| Screen at 1080p30 | 40 Mbps | 32 Mbps |
| Screen at 1080p60 | 60 Mbps | 48 Mbps |

Cameras use the small size when several are on, because the tiles are small too. Rows add up when used together. The host can set the most upload Tincan may use, and Tincan tells the host when that limit is lowering quality.

## Screens

The Room look stays: black, tiles, chat beside them, and colour only as a thin outline while someone talks. Each person's default colour is different.

```
+----------------+----------------+---------------------------+
| Skroople       | Ada            | Friday crew  v            |
|           Host |                |                           |
+----------------+----------------+  Ada  21:04               |
| Deniz          | Can            |  did you see this         |
|                |          muted |                           |
+----------------+----------------+  Can  21:05               |
| Elif           | Mert           |  [picture]                |
|                |        offline |                           |
+----------------+----------------+                           |
| mic deafen cam screen  [Leave]  |  Write to Friday crew     |
+---------------------------------+---------------------------+
```

- While a screen is shared, it takes the large area and the tiles become one row below it.
- The chat's name at the top opens a menu with your chats, **New group** and **I have a code**. Unread chats are marked there.
- You can be in one call at a time. Opening another chat does not leave the call.
- The first screen offers **Start a group** and **I have a code**. One box accepts both kinds of code. The two-person setup, which needs a server, moves under "More options".
- Group settings: members, invite code, remove someone, hosting, upload limit, file space, leave group.

## Privacy and safety

- The meeting point sees IP addresses, times and a group's random address. Connection details pass through it encrypted and signed, so it cannot listen in or pose as a member.
- Connections between PCs are encrypted. The host's PC can see and hear everything in the group, like any other member.
- The host and guests can see each other's IP addresses. **Groups are for people who know each other**, and the app says so when you start one and when you join one.
- Someone who was removed still knows the group's address at the meeting point. They cannot read, hear or join, but could see that it is in use. A new group solves that.
- The helper program accepts input from the network, so it checks the signature before anything else. It never opens your files or settings: it only hands data to Tincan, which checks it again.

## Costs

- **No bill is possible from groups.** They use only the Workers free plan, which stops working at its limits instead of charging. This holds as long as the account stays on that plan.
- **No Cloudflare relay in this version.** I said earlier that it could help with difficult networks. Cloudflare's pages mention no spending cap, and strangers' apps would report their own usage, so they could run up your bill. People on blocked networks see a clear message and can try having someone else host.
- **The daily limit is shared with your two-person chat.** The free plan allows 100,000 requests a day for your whole Cloudflare account. If groups used them all, your own chat would also stop connecting until 00:00 UTC. To reduce this:
  - guests leave the meeting point once connected;
  - it stores nothing, so it uses none of the daily write limit;
  - each IP address has a connection limit;
  - one server setting turns groups off at once, leaving your own chat on.
- Anyone can run their own meeting point and set its address in the app, because the server code is public.

It is unclear from Cloudflare's pages whether keep-alive messages count as requests, and the account's statistics do not show what counts against the limit. So the design assumes that each one counts. Today's app sends one every 20 seconds, which is 4,320 a day per PC. At that rate about 23 PCs connected all day would use up the limit. A test on 1 January 2027 showed that a connection stays open for 30 minutes even without any, so a waiting host sends one every 300 seconds. That is 288 a day, and half of the limit covers about 170 hosts.

## Parts

| Part | Change |
|---|---|
| Helper program (new, Go) | Accepts connections from listed members, passes on voice and video, measures connections, carries messages and files to the app. |
| Main process | Starts and stops the helper. Stores group messages with Electron's built-in SQLite. Holds keys. Keeps a list of chats instead of one account. |
| Window | Group session, group call, 6 tiles, chat menu, group settings. |
| Server | A second, storage-free class that passes connection details between PCs at one address. The existing class is not touched. |
| Build | GitHub builds the helper for Windows, Linux and both kinds of Mac, then packs it into the installers. |

Every PC keeps one connection to the host with a fixed set of lines: its own voice, camera, screen and screen sound going out, and 5 voices, 5 cameras, a screen and its sound coming in. The host's own window connects to the helper in the same way, so there is one call path to build and test.

Group codes start with `tincan2.`, so older versions reject them cleanly. Apps exchange a version number when connecting and ask for an update if they do not match.

## Test first

These can change the design, so they come before any screens:

1. **Connecting through real routers.** Two different networks, such as home internet and a phone hotspot. This has never been tested, even for two people.
2. **Load on the host.** Passing 1080p60 to 5 viewers while a game runs.
3. **Two sizes at once.** Whether the graphics card can encode both, and how much it costs the person sharing.
4. **Windows Firewall.** Whether the helper program causes a warning, and whether connections still work if the person presses Cancel.
5. **Keep-alive interval.** How rarely a waiting host can send one before Cloudflare or a router drops the connection.

If test 1 fails on common networks, hosting needs a relay or router setup, and this design comes back to you.

## Build order

Each stage is usable and released before the next one starts.

1. The tests above.
2. Group chat: hosting, joining, members, messages, files.
3. Group voice.
4. Cameras and screen sharing.

Groups stay marked as a beta until stage 4 is done.

## Testing

- Automated: signatures, member list, removal, code changes, filling in missing messages after a host change, file limits, choosing between two hosts, meeting point limits, and every existing two-person test.
- On this PC: one host and 5 simulated guests for chat, voice, cameras, sharing, a slow guest, and the host quitting during a call.
- With people: a real call on at least 3 different home networks before the beta label goes.

## Needs the user

- Permission to install Go on this PC, for building the helper program.
- A phone hotspot for a few minutes, for test 1.
- Permission to deploy the updated server to your Cloudflare account.

## My calls, please check

1. Your Cloudflare server is the meeting point for everyone who downloads Tincan, with an off switch.
2. First-time joining needs the creator to be hosting.
3. New members can read the earlier messages.
4. A host leaving ends the call.
5. One shared screen at a time. It was planned up to 1080p60; since stage 4 it goes up to 2160p60, and the picker shows how much of the host's upload that uses.
6. No relay, so some networks will not be able to connect.

## Changes approved with stage 2

These replace what is written above where the two differ.

1. Stage 2 has no helper program. Messages and files go through the connections that the app itself can make. The Go helper comes with the calls in stage 3.
2. The upload limit setting comes with stage 4, when there is video to limit.
3. Only the person who started the group sees its invite code and can remove people.
4. On disk, texts, names, files and keys are encrypted. Times, sizes and random IDs are not, so the app can find messages without opening all of them.
5. Someone who leaves a group keeps a place in it until the creator removes them.
6. The public app uses the project owner's server as the meeting point. Another one can be entered under More options.

## Changes approved with stage 3

These replace what is written above where the two differ.

1. The Go helper program waits until stage 4. Its job is passing on video without re-encoding, and voice does not need that. In stage 3 the host's Tincan passes on the voices itself.
2. A call goes on when the host leaves only the call. It ends when they stop hosting or quit. While others talk, the host sees who is in the call.
3. After a short network break, people return to the call by themselves for up to 20 seconds.
4. Calls need 0.5.0 on both sides. Older versions keep chatting in the group and do not see calls.
