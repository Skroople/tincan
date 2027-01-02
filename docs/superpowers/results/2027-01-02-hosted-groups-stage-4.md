# Hosted groups, stage 4: results

Cameras and screen sharing in groups. Measured on 2 January 2027 on one Windows 11 PC (Ryzen 7 5800X3D, RTX 3070) with real copies of Tincan and made-up cameras and screens: `node scripts/groups.mjs video slow sizes voiced`.

| Check | Result |
|---|---|
| First camera at all six | 1.4 s |
| Each picture under the right name, also after quick changes | yes |
| Shared 1080p60 screen at all five viewers | 1.2 s, its sound 0.4 s later |
| The video program with six cameras and a 1080p60 screen | 1.4% of the processor |
| Voice lost meanwhile | 0.00% |
| The video program is killed | pictures are back after 15 s, voice goes on |
| Someone who shares quits | their pictures are gone after 12 s |
| 720p, 1080p, 1440p and 2160p at 30 and 60 fps | each arrives in its size, at 54 fps or more when 60 was chosen |
| A viewer with 4 Mbps while 12 Mbps are shared | gets 720p at 28 fps, longest still picture 0.7 s, hears everyone; others keep 1080p60 |
| A guest with 0.5.0 | hears and talks as before, sees no pictures |
| A host with 0.5.0 | voice works; the others read that cameras need an update |

## Changed while building

- 480p was removed from the choices, at the user's wish. Who had chosen it gets 720p.
- Lost packets are sent again only up to a fifth of what a viewer gets. Without this limit, a viewer with a full connection asked for so much again that the picture stood still for up to 12 s.
- When a try of the large size fails, the viewer goes back to what worked before, and the large size stops at once.

## Not tested

- Real cameras, and a screen with a real game, in a group.
- Computers at different homes, and a host with a slow upload.
- macOS and Linux.
- Graphics cards from AMD and Intel.
