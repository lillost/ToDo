# Cadence Checklist (internal server)

A recurring checklist that every system on your network shares. Activities, and what is done,
skipped or still due, are stored on the server, so the list looks the same from every computer.

Needs Node.js 18 or newer. No packages to install.

## Run it

```
node server.js
```

The server prints the addresses to open, for example `http://192.168.1.20:8080`. Open that address
from any computer on the network.

| Setting | Default | What it does |
| --- | --- | --- |
| `PORT` | `8080` | Port to listen on |
| `HOST` | `0.0.0.0` | `0.0.0.0` serves the whole network; `127.0.0.1` serves only this machine |
| `DATA_DIR` | `./data` | Folder holding `activities.json`, the only file with your data |
| `CADENCE_USER`, `CADENCE_PASS` | not set | Turns on a username and password prompt (HTTP Basic) |

Example with a password:

```
PORT=8080 CADENCE_USER=team CADENCE_PASS='choose-a-long-passphrase' node server.js
```

On Windows PowerShell:

```
$env:CADENCE_USER="team"; $env:CADENCE_PASS="choose-a-long-passphrase"; node server.js
```

## Keep it running

Linux (systemd), saved as `/etc/systemd/system/cadence.service`:

```
[Unit]
Description=Cadence Checklist
After=network.target

[Service]
WorkingDirectory=/opt/cadence-server
ExecStart=/usr/bin/node server.js
Environment=PORT=8080
Environment=CADENCE_USER=team
Environment=CADENCE_PASS=choose-a-long-passphrase
Restart=on-failure
User=cadence

[Install]
WantedBy=multi-user.target
```

Then `sudo systemctl enable --now cadence`.

Docker:

```
docker run -d --name cadence --restart unless-stopped -p 8080:8080 \
  -v "$PWD":/app -w /app -e DATA_DIR=/app/data node:22-alpine node server.js
```

## Task types

Pick the type in the "Add activity" form.

| Type | Use it for | How it behaves |
| --- | --- | --- |
| Scheduled | A set date and time that repeats hourly, daily, weekly, monthly, quarterly or yearly | Comes due once per interval. Done or skipped, it stays hidden until the next one. Missed intervals never pile up. |
| Daily, any time | Something to do 1, 2 or 3 times a day with no set time | Shows every day with a progress count such as 1 of 3. Each Done adds one. Reaching the count, or choosing Skip today, hides it until tomorrow. Progress starts over each day and missed days are not carried forward. Start and end dates are optional. |
| One-time task | Something that just needs doing, with no start or end | Stays on the list until you mark it done. Undo brings it back. |

Daily counts are added up by the server, so two people tapping Done at the same moment are both counted.

## Good to know

- **Backups:** copy `data/activities.json`. To restore, stop the server, put the file back, start it.
- **Who can edit:** without a password, anyone who can reach the port can change the list. Use the
  password setting, a firewall rule, or both. HTTP Basic sends the password unencrypted, so on a
  network you do not fully trust, put the server behind an HTTPS reverse proxy (nginx, Caddy, IIS).
- **System notifications:** browsers only allow them on HTTPS pages or on `localhost`. Over plain
  `http://` the page still shows its banner, tab-title count and chime. All of these work only while
  the page is open in a browser tab.
- **Time zones:** each browser works out due times in its own time zone, so keep every system on the
  same one. If two systems use different zones, "done" on one may not register on the other.
- **Fonts:** the page asks Google Fonts for its typefaces and falls back to system fonts when the
  network cannot reach them, so it also works on a network with no internet access.
- **Due alerts:** only scheduled activities send them. Daily and one-time tasks have no set time, so they appear on the list without an alert.
- **Upgrading:** replace `server.js` and `public/index.html`. Your existing `data/activities.json` keeps working as it is.
- **Syncing:** open pages refresh every 10 seconds and whenever you return to the tab.
- **Health check:** `GET /healthz` answers `ok` and needs no password.
