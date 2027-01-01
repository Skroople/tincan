# Hosted groups, stage 2: results

Group chat between up to six computers, without calls. Measured on 1 January 2027 on one Windows 11 PC with a local server, using `node scripts/groups.mjs`. Six copies of the app ran side by side, so these numbers show that it works, not how fast it is over the internet.

| Check | Result |
|---|---|
| One person starts a group and five join with the code | all six online after 3.4 s |
| Messages from all six, an edit, a reaction and a picture reach all six | 0.1 s each |
| A 300 MB file goes from one guest to another through the host | 24 s, same SHA-256 |
| Extra memory the host needs for it | 150 MB, below the limit of 200 MB |
| The host quits | the other five see it after 0.1 s |
| Another person hosts | the other four are back, with everything, after 2.1 s |
| A removed person sees it and cannot return with the old code | 2.3 s |
| The server is stopped while a group is connected | the chat continues |
| A two-person call and its chat beside the group | both continue, and nothing from it reaches the group |
| A profile from 0.3.0 | its conversation opens as before |

When the host's computer crashes or loses its network, it cannot say goodbye. The others then notice after 5 to 15 seconds.

## Not tested yet

- A group between two homes. Every check here ran on one computer. Groups stay marked "Beta" until at least three groups between different networks have worked.
- macOS and Linux beyond the automatic start test.
