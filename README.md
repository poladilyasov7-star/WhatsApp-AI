# VaroDix — private sharing archive

A responsive private web archive with two access roles (one shared admin credential and one shared visitor credential), admin-only publishing, text comments, photo comments, and browser-recorded voice comments.

## Important security limits

- A normal website **cannot reliably block screenshots or screen recording** across Android, iPhone, and desktop browsers. Browser JavaScript/CSS cannot override operating-system capture. This project does not claim otherwise.
- It applies limited friction (context-menu/drag prevention) and serves uploaded media only through authenticated routes. Video controls disable the browser's standard download UI where supported; this is not DRM.
- A logged-in visitor can still photograph the display, record it externally, copy visible text, or use developer tools. For sensitive content, share only with people you trust.
- Add dynamic per-viewer watermarking and a native Android/iOS app with platform-specific capture controls if stronger deterrence is required. Even native controls cannot stop external-camera capture.
- The supplied passwords were deliberately **not embedded** in the ZIP or source code. Configure new secrets in Render environment variables. Since credentials were pasted into chat, rotate them before production.

## Run locally

1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env`.
3. Set a random `SESSION_SECRET` of at least 32 characters and choose new `ADMIN_PASSWORD` / `USER_PASSWORD` values.
4. Run `npm install` then `npm start`.
5. Open `http://localhost:3000`.

## Deploy to Render

1. Create a **Private** GitHub repository and upload the project files (do not upload `.env`, `data/`, `uploads/`, or `node_modules/`).
2. Create a Render Web Service connected to that repository.
3. Add a persistent disk mounted at `/opt/render/project/src/data` (the included `render.yaml` requests one; availability/pricing depends on your Render plan).
4. Set these Render environment variables: `SESSION_SECRET` (random 32+ characters), `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `USER_USERNAME`, `USER_PASSWORD`, `NODE_ENV=production`, `COOKIE_SECURE=true`.
5. Deploy. Use HTTPS. Keep the Render service and database credentials private.

## Storage and scaling notes

SQLite and uploaded media are stored under `data/`; a persistent disk is required on Render to retain them across deploys/restarts. This single-instance starter is not designed for multiple server instances. For larger deployments, migrate database and media to managed PostgreSQL/object storage with private buckets and short-lived signed URLs.

## Included endpoints

- `POST /api/login`, `POST /api/logout`, `GET /api/me`
- `GET /api/posts`
- `POST /api/posts` (admin only)
- `DELETE /api/posts/:id` (admin only)
- `POST /api/posts/:id/comments`
- `GET /media/:name` (authenticated)

Uploads accept common image/video/audio formats and PDF, with a configurable size limit. This is a starter implementation; conduct a security review and backup test before storing highly sensitive material.


### Render Node version
This project pins Node.js 22.16.0 using `.node-version`, `engines.node`, and `NODE_VERSION` in `render.yaml`. This avoids native `better-sqlite3` compilation failures seen on Node.js 26. Do not change the runtime to Node 26 for this dependency version.
