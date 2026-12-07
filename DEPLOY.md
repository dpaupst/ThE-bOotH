# The Booth — Permanent Public Link (Deploy Guide)

## The problem
Right now The Booth runs on this computer and reaches the internet through a
free Pinggy tunnel. That tunnel dies after 60 minutes and gives a new random
link every time — no good for a whole party, and the QR code would stop
working mid-gig.

## The fix: host it on Render (free)
Render gives the app a **permanent** web address, e.g.
`https://the-booth-xxxx.onrender.com`, that never changes and never expires.
The QR code on the DJ view is built from the page address, so once the app
lives at that permanent address, the QR just works — every gig, all night.

- Cost: **$0** (Render free plan).
- The DJ view, guest view, per-event queues, QR code, party search and the
  loud 1980s graffiti guest look all come along as-is — this is the same app,
  just hosted somewhere permanent.
- Free-plan note: if nobody opens the app for 15 minutes it goes to sleep and
  the first visit takes about 30–60 seconds to wake it up. During a party,
  with guests using it, it stays awake. Open the DJ view a few minutes before
  doors so it is warm.
- Events live in the server's memory: if Render restarts the app, any live
  event is gone and you start a new one. That is the same as today — events
  are per gig anyway.

## What Doug needs to do (about 10 minutes, one time)
Everything below is already prepared. The only part nobody else can do is the
sign-ins — they use Doug's own Google/GitHub accounts.

### 1. Put the code on GitHub (5 minutes)
1. On his phone or computer, go to https://github.com/signup and create a
   free account with his Gmail (dpaupst35@gmail.com). If he already has a
   GitHub account, just sign in.
2. Create a new repository called `the-booth` (public, no README needed).
3. Push this folder to it. From a terminal on this machine (Kit can do this
   part once the repo exists):
   `git remote add origin https://github.com/<his-username>/the-booth.git`
   `git push -u origin main`

### 2. Deploy it on Render (5 minutes)
1. Go to https://dashboard.render.com and click **Sign up** — use
   **Continue with GitHub** (or Google), so it connects to the same account.
2. Click **New +** → **Web Service** → pick the `the-booth` repository.
3. Render reads `render.yaml` in the repo and fills everything in itself
   (free plan, start command `node server.js`). Just click **Create Web
   Service**.
4. Wait a couple of minutes for the first deploy. Render shows the permanent
   URL at the top of the page, e.g. `https://the-booth-xxxx.onrender.com`.

### 3. Use the permanent URL
- DJ view: `<that URL>/?dj=1` — open it, type the event name, Start new
  event, and the QR code on screen now encodes the permanent link.
- Guests: open the link, search the party name or type the 4-letter party
  code, tap Join, request songs. Or scan the QR.
- That is the link to print, post and reuse at every gig. It never changes.

## Other options that were checked (and why they are not the answer)
- **Pinggy free:** works, but 60-minute limit and a new random link each run.
  Pinggy Pro ($3/month, or $2.50/month billed yearly) would give a permanent
  subdomain — there is a 7-day free trial with no credit card if Doug wants a
  quick stopgap, but it is not free forever.
- **Serveo:** a reserved subdomain needs a Google/GitHub login to register an
  SSH key, and the public URL could not be verified as reachable from outside
  here (it answered 502/403 in testing), so it is not recommended.
- **This computer's own internet address:** inbound connections are blocked,
  so the app cannot be reached directly.
- **Vercel / Netlify / Railway / Fly.io:** all need an account too, and
  Vercel/Netlify cannot run this app as-is (it is a small always-on server,
  not serverless functions). Render fits it exactly, which is why it is the
  pick.

## Files in this folder
- `server.js` — the app (Node, zero dependencies). Listens on `0.0.0.0:$PORT`
  so a host can reach it.
- `public/index.html` — guest + DJ views, loud 1980s graffiti guest side,
  clean DJ side.
- `package.json`, `render.yaml` — what Render needs to run it.
- `start.sh` — old local tunnel starter (Pinggy, 60-minute limit). Only for
  testing now, not for gigs.
