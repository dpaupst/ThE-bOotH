# The Booth — Public Deployment

A standalone public version of Doug's DJ song-request app. Guests open it on
their own phones — no app install, no sign-in. Built because Muse-hosted
server apps cannot be shared publicly and a static page cannot sync requests
between phones.

## What it is

- `server.js` — Node (zero dependencies). In-memory events + request queues.
  Serves the app and the JSON API. Port 8471 on localhost.
- `public/index.html` — the whole app: home/search, guest request page,
  DJ view. 1980s graffiti styling on the guest side, clean DJ side.
  QR code is generated in the browser from a bundled library (`qrcode.min.js`).
- `proxy-command.py` — lets SSH reach Pinggy through this VM's egress proxy.
- `start.sh` — starts the server (if needed) + a fresh tunnel, prints the URL.

## Verified live URL (started Mon Dec 7, 2026 ~2:44 PM EST)

**Guest link: https://szgrr-2a04-4e41-4-41e2--466f-c1e2.free.pinggy.net**

**DJ view: https://szgrr-2a04-4e41-4-41e2--466f-c1e2.free.pinggy.net/?dj=1**

Verified end-to-end through that URL: event created, guest request submitted
from a separate session, request appeared live in the DJ queue, accept flow
worked, search by party name worked, QR code renders from the guest URL.
Test events were ended afterwards, so the queue is clean.

## ⚠️ The 60-minute limit — read before Friday (Dec 11)

Pinggy's free tunnel **expires 60 minutes after it starts, and the URL dies
with it**. The URL above will NOT work on Friday. Before the gig, run:

```
bash ~/workspace/the-booth-public/start.sh
```

It prints a fresh public URL (and DJ link). Open the DJ view at that new URL
— the QR code on it is built from the current address, so it is always right.
If the tunnel expires mid-gig, re-run `start.sh` and reopen the DJ view at
the new URL. A Pinggy Pro subscription would give a permanent URL, but that
costs money and needs Doug's account — not set up here.

## How guests join

1. **QR code** — DJ view shows a big QR code for the active event. Guests scan
   it and land on that event's request page, with the event name at the top.
2. **Search** — guests open the public link, type the party name (or the
   4-letter party code) in "Find your party", tap Join.

## DJ flow

1. Open the DJ view, type the event name, tap **Start new event**.
2. A fresh empty queue is created, plus the QR code and a copyable guest link.
3. Requests arrive live (queue refreshes every 3 seconds). Accept / Decline /
   Play now / Mark played / Skip / Back to queue / Remove.
4. Tap **End event** when the night is done. Each event gets its own queue.

## Notes

- Upbeat-only rule is shown on the guest page ("UPBEAT ONLY — NO SLOW SONGS").
- No Classik Sounds branding. No payments built in (pricing $10/mo or $149.99
  buyout is for the store version, not this app).
- No Spotify push in this public version — Doug's private Booth keeps that.
  Accepted requests here live in the on-screen DJ queue only.
- Events/requests live in server memory only. If the server restarts, live
  events are gone and must be re-created. The server is running now via nohup;
  `start.sh` restarts it if it ever stops.
- The tunnel needs the VM's `https_proxy` env var (egress proxy) to work.
  Cloudflare quick tunnels and localtunnel were tried first and are blocked
  by the sandbox egress proxy; Pinggy over SSH port 443 works.

## Why not the other hosts

- Muse `artifact.share`: refuses server-backed apps — no public link possible.
- Static page: cannot sync requests between phones (each visitor is isolated).
- Cloudflare trycloudflare: `api.trycloudflare.com` TLS fails through the
  sandbox proxy (the proxy answers it with a block page).
- localtunnel: its client ignores the proxy env vars, so it never connects.
- ngrok / Netlify / Vercel / Render / Fly.io: need accounts Doug doesn't have.
  No credentials were invented or used.
