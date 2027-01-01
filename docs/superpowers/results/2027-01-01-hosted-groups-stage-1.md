# Hosted groups, stage 1: results

Measured on 1 January 2027 on one PC: Windows 11, Ryzen 7 5800X3D, RTX 3070, Electron 45.

| Test | Pass mark | Measured | Result |
|---|---|---|---|
| 1. Routers | 10 of 10 connect, one holds 60 s | | open |
| 2. Host load | at most 10% processor, 5 ms p95, 0.1% lost, 5% fewer frames | 1.9%, 2.0 ms, 0%, 0.2% | **pass** |
| 3. Two sizes | both on the graphics card, large size 55 fps or more | both, 59 fps (H.265) | **pass** |
| 4. Firewall | test 1 passes after Cancel | | open |
| 5. Keep-alive | a ping every 300 s or slower holds for 30 minutes | all held, even without pings | **pass** |

## 2. Host load

One person shares 1080p60 at 12 Mbps to 5 viewers, and all 6 people send a camera (0.5 Mbps) and a voice (64 kbps). The relay sent out 78 Mbps over 66 viewer connections for 60 seconds. The real design needs fewer connections, because each person gets one for everything.

| Running at the same time | 3D page | Slowest 1% | Relay |
|---|---|---|---|
| 3D page alone | 141.9 fps | 131.2 fps | |
| Hosting the call | 141.6 fps | 131.9 fps | 1.9% of all cores |
| Sharing one size | 136.7 fps | 119.5 fps | 0.5% |
| Sharing two sizes | 137.0 fps | 120.1 fps | 0.8% |

Added delay: 0.5 ms in the middle, 2.0 ms at p95, 2.5 ms at p99. None of 576,000 packets were lost.

Hosting costs almost nothing. Sharing a screen costs about 3.5% of the frame rate, as it already does today. Sending a second size adds nothing measurable.

The 3D page stands in for a game: 2560x1440, no frame limit, graphics card about 90% busy.

## 3. Two sizes at once

| Way of sending | Codec | Large size | Small size |
|---|---|---|---|
| One track, two sizes (simulcast) | H.265 | 1920x1080, 59 fps, graphics card | 1280x720, 30 fps, graphics card |
| One track, two sizes (simulcast) | H.264 | 1920x1080, 56 fps, graphics card | 1280x720, 30 fps, graphics card |
| One track, two sizes (simulcast) | VP9 | 1920x1080, 20 fps | not sent |
| Two separate tracks | H.265 | 1280x720, 54 fps, graphics card | stopped |
| Two separate tracks | H.264 | 960x540, 56 fps, graphics card | 853x480, 27 fps, processor |

**Decision:** groups send simulcast on one track, with H.265 first and H.264 second. VP9 is left out. Both sizes went through the relay and were decoded on the other side.

## 5. Keep-alive

Six connections to a temporary Worker with a sleeping Durable Object, from one home network: a ping every 60, 120, 300, 600 and 900 seconds, and one with no pings. All six were open after 30.5 minutes and answered. The Worker was deleted afterwards.

**Decision:** a waiting host sends a ping every 300 seconds. Cloudflare would allow less, but other routers may forget a quiet connection sooner than this one. If every ping counts as a request, that is 288 a day per host instead of 4,320. Half of the free daily limit then covers about 170 hosts that wait all day, and the other half is left for joining and the two-person chat.

## Not tested

- More than one pair of networks. Company, school and some mobile networks can be harder.
- Macs, Linux, and graphics cards from AMD or Intel.
- A real 78 Mbps internet upload. The load test stayed inside the PC.
- Choosing the size for each viewer from the measured connection. That comes in stage 4.
- A real game.
- Quiet connections on other routers, or for longer than 30 minutes.
