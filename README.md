# Rolecall

Rolecall finds the endpoints in your API that answer the wrong people.

Give it your Swagger file, a test login for each role, and the rules for who may use what. It calls every endpoint as every role, compares the answers with your rules, and shows what opened up since the last release.

![Two releases compared, with the endpoints that opened up in red](docs/compare.jpg)

## Try it

You need Node.js 24 or newer.

```bash
git clone https://github.com/Mohsin-00/rolecall-api-checker.git
cd rolecall-api-checker
npm install
npm run dev
```

Go to http://localhost:4000 and choose **Open the demo**. It creates a private workspace for a made-up tool hire company, with two finished checks. The API behind it is real and runs on your machine, so you can start a new check against release 2.5 and see all but one of the problems fixed. You can switch between owner, staff and viewer in the bar at the top.

## What it does

**Compares two checks.** Every endpoint and role that changed between two releases: newly exposed, newly blocked, newly showing a private field, newly accepting bad tokens, or fixed.

**Tests tokens.** Every protected endpoint is called without a token, with garbage, and with a real token that has edited claims, an altered signature, no signature, or a past expiry date. All of them must be refused.

**Watches private fields.** List names such as `salary` or `*token*` and who may see them. You get an alert when a response shows one to anyone else. Only the field name and its position are stored, never the value.

**Suggests rules.** Paths, methods and the security section of your Swagger file give a first set of rules, such as admin only for `/admin`. You read them before they are saved.

**Runs on a schedule.** Every hour, day, weekday or week, in your time zone, with an email when something new turns up.

**Explains the fix.** Each problem comes with steps to solve it, on screen and in the PDF and Excel reports.

**Works for a team.**

| | Owner | Staff | Viewer |
| --- | :-: | :-: | :-: |
| Read results, download reports | Yes | Yes | Yes |
| Change rules and logins, run checks | Yes | Yes | |
| Invite people, delete projects, allow requests that change data | Yes | | |

Rules can be imported from Excel or CSV, with a preview of every change, and exported to Excel, CSV or PDF. The history records who changed what, and the value before. Reports can be shared through a link that expires, or on WhatsApp.

![One check, with the problems it found and how to fix them](docs/check.jpg)

## Check your own API

1. Create an account and add a project with the address of your API and its Swagger file (OpenAPI 3 or Swagger 2, JSON or YAML).
2. Prove that the API is yours. Put the code you are given at `/.well-known/rolecall.txt`, or in a DNS TXT record. Nothing else is sent before that, and the proof is checked again every 30 days.
3. Add a test login for each role: email and password, bearer token, basic auth, header or cookie.
4. Accept the suggested rules, change them, or import your own.
5. Run a check.

Use a test environment if you have one. Only requests that read data are sent. An owner can turn on POST, PUT, PATCH and DELETE for a project, and those requests really do create, change and delete records.

## Settings

Copy `.env.example` to `.env`. Everything has a default.

| Variable | Default | |
| --- | --- | --- |
| `APP_URL` | `http://localhost:4000` | The address people use. It appears in emails and links. |
| `PORT` | `4000` | |
| `DATA_DIR` | `./data` | Holds the SQLite database and the generated key. |
| `APP_SECRET` | generated | 32 characters or more. Encrypts the saved test logins. |
| `SMTP_URL` | none | Without it, emails are listed in the app and not sent. |
| `MAIL_FROM` | `Rolecall <no-reply@localhost>` | |
| `ALLOW_PRIVATE_TARGETS` | on in development only | Allows checks of localhost and private networks. |
| `DEMO_ENABLED` | `true` | Shows **Open the demo** on the home page. |
| `TRUST_PROXY` | `0` | Number of proxies in front of the app. |

## Run it on a server

```bash
npm ci
npm run build
npm start
```

Or with Docker:

```bash
docker build -t rolecall .
docker run -p 4000:4000 -v rolecall-data:/data -e APP_URL=https://rolecall.example.com rolecall
```

Put it behind a proxy that handles HTTPS, and back up the data folder. If you lose `APP_SECRET` or the generated `app.key`, the saved test logins cannot be read again.

## How it is kept safe

- Test logins and signing secrets are encrypted with AES-256-GCM and never sent back to the browser. Passwords are hashed with scrypt. Session, invitation, reset and share tokens are stored as hashes.
- Private and local addresses are refused at the moment of connecting, so a DNS record that changes after the proof does not help.
- Redirects are not followed. A test login only ever reaches the host you proved.
- Forged tokens are only sent with requests that read data.
- Exported CSV files cannot carry spreadsheet formulas.

## Development

```bash
npm test            # server, engine and access rules, against real HTTP servers
npm run typecheck
```

| Folder | |
| --- | --- |
| `server/engine` | Reads the Swagger file, sends the requests, judges the answers, compares checks |
| `server/routes` | The HTTP API |
| `server/reports` | PDF and Excel files |
| `server/demo` | The demo workspace and the sample API behind it |
| `shared` | Types, wording and fix steps used by the server and the website |
| `web` | The website, in React |

The server runs TypeScript directly in Node.js, with Express and the built-in SQLite module, so there is no database to install.

## License

[MIT](LICENSE)
