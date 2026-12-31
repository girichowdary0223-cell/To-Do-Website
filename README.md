# Planner: to-do list, reminders and notes

A website anyone can use with their own account. A person signs up with an
**email address or a mobile number** and a password; after that, only they
see their tasks and notes, on any phone or laptop.

- **To-do list**: Year, Date and Day columns, with an optional reminder time
  on each task.
- **Notes**: for meetings, discussions, your own thoughts and casual
  information. Each note has quick key points (mark one as important, or turn
  it into a to-do) and a notes checklist: every line has its own tick box and
  Enter starts a new line. A casual information note is simpler: just a title
  and the notes checklist, with no key points. Everything saves by itself.
- **Loading screen**: a 3D logo cube and the name "Planner" animate while
  the site starts. After the first visit the browser keeps a copy of the page
  (not anyone's data), so while a free server is waking up the animation
  plays straight away until the server answers.
- **Teams**: create a team and send its code to the people you want in it.
  Each task and note can be **private** (only you) or **shared** with one of
  your teams. For a shared task you choose who the reminder rings for: only
  you, or you and your team. Team members can see what is shared with them,
  but only the person who made it can change it.
- **Reminders**: they ring while the site is open in a browser tab, whether
  the tab is on screen or minimized. With pop-up alerts allowed, the server
  also sends each reminder to the browser at its time, so it pops up even when
  the site's tab is closed or paused, as long as the browser is running. When
  the browser is closed nothing rings, and a reminder whose time passed while
  it was closed stays quiet and shows as "passed" (Android phones can still
  get pop-up alerts with Chrome closed).

---

## 1. Put it online

Pick **one** of the three options. Option A costs nothing. Option B is the
easiest to keep running. Option C is for your own computer or server.

Options A and B deploy from GitHub. First put this folder in a GitHub
repository: on github.com, create a new repository, then use
**Add file → Upload files** and drag in everything from this folder.
(Button names on these sites change from time to time, so they may differ
a little from the steps below.)

### Option A: Render + Neon (free)

1. **Database.** Make a free account at **neon.tech**, create a project, and
   copy its **connection string**. It starts with `postgresql://`.
2. **Website.** Make a free account at **render.com**, then choose
   **New → Web Service** and pick your GitHub repository.
   - Language / runtime: **Node**
   - Build command: `npm ci --omit=dev`
   - Start command: `npm start`
   - Instance type: **Free**
   - Environment variables: add `DATABASE_URL` and paste the Neon
     connection string as its value.
3. Click **Deploy**. When it finishes, Render shows your site's address,
   for example `https://your-planner.onrender.com`. Share that link.

Free Render sites go to sleep after about 15 minutes with no visitors, so
the first visit after that takes up to a minute to load. A sleeping server
cannot send pop-up reminder alerts, so a reminder can then only ring if its
tab is still running (see [Keeping a free server awake](#keeping-a-free-server-awake)).

#### Keeping a free server awake

Pick one:

- **Built in**: in Render, open your service, then **Environment**, and add
  `KEEP_AWAKE` with the value `on`. The server then visits its own address
  every 10 minutes, only while a reminder is coming up for someone who gets
  pop-up alerts. With nothing coming up it may sleep; adding a reminder means
  visiting the site, which wakes it.
  A service that never sleeps uses up to about 744 of Render's 750 free hours
  a month, so do this only if it is your only free Render service.
- **Outside monitor**: make a free monitor at a site such as UptimeRobot that
  opens `https://your-planner.onrender.com/api/health` every 5 minutes.
- Or use a paid plan, which never sleeps.

> On Render you **must** set `DATABASE_URL`. Without it the site saves data
> in a file, and Render's free disk is wiped on every restart.

### Option B: Railway (about $5 a month, never sleeps)

1. Make an account at **railway.com** and choose **New Project → Deploy from
   GitHub repo**, then pick your repository.
2. In the same project, add **Database → PostgreSQL**.
3. Open your website service. Under **Variables**, add `DATABASE_URL` with
   the value `${{Postgres.DATABASE_URL}}` (Railway fills in the real address).
4. Under **Settings → Networking**, choose **Generate Domain**. That is your
   link to share.

Railway finds `npm start` by itself and sets `PORT` for you.

### Option C: Your own computer or server

**With Node.js**

1. Install **Node.js 22.13 or newer** (the "LTS" download at nodejs.org).
2. Open a terminal in this folder and run:
   ```bash
   npm install
   ```
   ```bash
   npm start
   ```
3. Open **http://localhost:3000**.

Everything is saved in `data/planner.db` inside this folder. You don't need
a database server.

**With Docker**

```bash
docker build -t planner .
```
```bash
docker run -d --name planner -p 3000:3000 -v planner-data:/data --restart unless-stopped planner
```

Data is kept in the `planner-data` volume, so it survives restarts and
updates.

**Making it reachable from the internet (https)**

Browsers only allow the pop-up reminder alerts on secure (https) sites, and
passwords should never travel without https. The simplest way is
[Caddy](https://caddyserver.com), which gets a free certificate by itself.
Point your domain at the server, then run:

```bash
caddy reverse-proxy --from planner.example.com --to localhost:3000
```

If you use nginx instead, keep these lines in the `location` block so
logins work:

```nginx
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
```

---

## 2. Settings

All settings are optional.

| Setting        | What it does                                                         | Default                 |
| -------------- | -------------------------------------------------------------------- | ----------------------- |
| `PORT`         | The port the website listens on.                                      | `3000`                  |
| `DATABASE_URL` | A PostgreSQL connection string. When set, all data is stored there. | not set (uses a file)   |
| `DATA_DIR`     | Folder for the database file when `DATABASE_URL` is not set.         | `./data` (`/data` in Docker) |
| `KEEP_AWAKE`   | `on`: keeps a free server that sleeps (like Render's) awake while the site is in use, so reminder alerts go out on time. | off |
| `PUBLIC_URL`   | The site's address, used by `KEEP_AWAKE`. Render fills this in by itself. | Render's address |

The file database needs a disk that is kept between restarts: your own
computer, a server, a Docker volume, or a hosting "persistent disk".

---

## 3. How accounts work

- **Sign up** with an email address **or** a mobile number, plus a password
  of at least 8 characters. A name is optional.
- **Mobile numbers need the country code** when signing up, for example
  `+91 98765 43210` or `+1 415 555 0100`. When logging in, the `+` can be
  left out.
- **Recovery code.** Right after sign-up, the site shows a one-time code
  such as `7KQ2M-PX4RA`. If someone forgets their password, they choose
  **Forgot password?** and enter the code to set a new one. They then get a
  new code. The site sends no emails or text messages, so nothing costs
  money and there is no outside service to set up. **If someone loses both
  their password and their code, the account can't be recovered.**
- People can change their password, log out, or delete their account (and
  all of its data) from the round account button at the top right.

### Security

- Passwords are stored only as a salted **scrypt** hash, never as plain text.
- Logins last 30 days, in a cookie that page scripts can't read. Changing or
  resetting a password signs out every other device.
- After too many wrong passwords, logins to that account (or from that
  network address) are blocked for a few minutes.
- Each person can only read and change their own tasks and notes.

---

## 4. Reminders, in detail

- A reminder rings at its time while the site is open in any browser tab,
  including a minimized tab or a tab in the background. A chime plays, a
  large yellow reminder appears, and the person can mark the task **done**
  or **snooze** it for 5 or 15 minutes.
- The chime is a loud alarm sound, brought up to full level, so it is as loud
  as the device's volume allows. No website can play sound above the system
  volume, or at all when it is muted, so keep the volume up. Pop-up alerts
  also ask phones to vibrate, which works with the sound turned down (if the
  phone's notification settings for the browser allow vibration).
- After a person taps **Allow pop-up alerts**, the system notification
  appears too, even when another window is in front. This needs https (or
  `localhost`).
- **Alerts sent by the server**: the page can only ring while its tab is
  open and running, and browsers pause, and later unload, tabs that stay in
  the background. So once pop-up alerts are allowed, the server also sends
  each reminder to that browser at its time (Web Push, through the browser's
  own push service: Google for Chrome, Mozilla for Firefox, Microsoft for
  Edge, Apple for Safari). It arrives as a pop-up even when no tab of the site
  is open, or its tab is paused or unloaded, as long as the browser is
  running. Nothing to set up: the server makes its own keys on first start.
  - It goes to every browser where the person is logged in and allowed
    pop-up alerts. Logging out on a browser stops it there, and so does
    blocking notifications for the site, or not using the site on that
    browser for 30 days (the login runs out).
  - A browser whose open page already rang a reminder is not sent it again.
    A tab that checked in during the last 2½ minutes gets 8 seconds to ring it
    first; after that the alert is sent.
  - The pop-up and the page's own alert share one label, so a reminder never
    shows twice. When the pop-up has shown, the page does not ring it again.
  - If the computer was asleep at the reminder time, the alert is dropped
    after 5 minutes; the page then rings the reminder when you come back.
  - The server must be awake at the reminder time. See
    [Keeping a free server awake](#keeping-a-free-server-awake).
- When the browser is closed, nothing rings. Reminders that passed while it
  was closed do not ring later; the list shows them as "passed". (An alert
  sent while a computer's browser is closed is dropped after 5 minutes.
  Android phones get alerts even when Chrome is closed, because Android
  delivers them for Chrome.)
- Phones pause pages that are not on screen to save battery. With pop-up
  alerts allowed, reminders still pop up (Android Chrome; on iPhone, only
  after adding the site to the Home Screen).
- **Team reminders**: when a shared task's reminder is set to "Me and my
  team", it also rings for each team member at that time, with the same rules
  (on the page while it is open, and as a pop-up alert). Each person can snooze or
  dismiss it for themselves; only the person who made the task can mark it
  done.

---

## 5. Backups

- **PostgreSQL** (Neon, Railway): use the backup feature of your provider.
- **File database**: stop the site and copy the `data` folder (or the
  `planner-data` Docker volume).

## 6. Checking that it works

```bash
npm test
```

This runs 16 automatic checks against a temporary database: sign-up and
login by email and by mobile number, wrong passwords, password reset with
the recovery code, keeping each person's data separate, size limits, attack
protection, rate limits, the ticks in the notes checklist, and teams (only
members see shared items, leaving or being removed makes them private again), and
reminder alerts from the server (sent on time, encrypted, even with no tab of the
site open, not again to a browser whose page rang it, stopped by logging out,
team reminders only to the right people). To run them against PostgreSQL, set
`DATABASE_URL` first.

## Files

```
server.js          the web server and all /api routes
lib/auth.js        passwords, logins, recovery codes, rate limits
lib/db.js          database (PostgreSQL, or a built-in SQLite file)
lib/push.js        reminder alerts sent by the server (Web Push)
lib/validate.js    checks every task and note before saving
public/            the website itself (HTML, CSS, JavaScript, icons)
test/api.test.js   automatic checks
Dockerfile         container image for Option C
```
