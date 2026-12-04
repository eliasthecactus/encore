# Encore

Self-hosted karaoke for any song. Search YouTube Music, and Encore downloads the track, splits it into vocals and instrumental with an AI model, finds synced lyrics and plays it on a big screen with a slider for how much of the original singer you still want to hear.

- **Any song**: search YouTube Music or paste a YouTube link. Audio comes from yt-dlp, metadata and cover art from YouTube Music.
- **Vocal slider**: Demucs (Meta's source separation model) splits every song into `vocals` and `instrumental`. Both stems play sample-locked in the browser, the slider is just the vocal volume (0 % = pure karaoke, 30 % = guide vocals).
- **Synced lyrics**: from [LRCLIB](https://lrclib.net) or YouTube Music, with a fill effect, countdown dots in instrumental breaks and a per-song timing offset. You can paste your own LRC.
- **Phone friendly, installable, offline**: on phones the app gets a bottom tab bar and touch-sized controls. Install it to the home screen or start menu (Edge, Chrome, Android, iOS Safari). Save songs on a device and they play without a connection to Encore, with lyrics and word timing. Needs https, see [Install as an app](#install-as-an-app).
- **Word timing**: LRC files only time whole lines, often for a slightly different release. Encore aligns every word on the separated vocal track (torchaudio's MMS_FA model, CPU is fine, about 20 to 60 s per song), so the fill follows the singer and rests in pauses. Lines it is unsure about keep the LRC time, and plain lyrics without timestamps get synced the same way. Latin-script lyrics only for now.
- **Backgrounds**: aurora (colours taken from the cover), audio visualizer, cover art, the official music video (muted, synced), or your own uploaded image or video.
- **Rooms**: start a room on the big screen and friends join from their phones with a 6 digit code, typed or scanned with the camera. Every room has its own queue, people and stage settings; the library is shared. Room admins also control the stage from their phones: play, pause, skip, jump, vocals, volume and background. See [Rooms](#rooms).
- **Admin**: one admin password opens `/admin`, with all rooms, the library (lyrics, processing, deleting) and the settings. See [Admin](#admin).
- **Five languages**: everyone sees Encore in their browser's language: German, French, Italian, Spanish, and English for all others.
- **Everything stays local**: processed songs live in a mounted folder, settings in `config.json`, data in SQLite. A song is prepared once and starts instantly after that.

## Run it

Both variants use the latest release from GHCR: `ghcr.io/eliasthecactus/encore:latest` (amd64 and arm64).

### Docker run

```bash
docker run -d --name encore \
  -p 8080:8080 \
  -e PUID=1000 -e PGID=1000 -e TZ=Europe/Zurich \
  -v "$(pwd)/config:/config" \
  -v "$(pwd)/library:/library" \
  --restart unless-stopped \
  ghcr.io/eliasthecactus/encore:latest
```

### Docker Compose

Save this as `docker-compose.yml` (same as the [one in this repo](docker-compose.yml)):

```yaml
services:
  encore:
    image: ghcr.io/eliasthecactus/encore:latest
    container_name: encore
    ports:
      - "8080:8080"
    environment:
      - PUID=1000
      - PGID=1000
      - TZ=Europe/Zurich
    volumes:
      - ./config:/config     # settings, SQLite database, AI models, backgrounds
      - ./library:/library   # processed songs
    restart: unless-stopped
```

then start it:

```bash
docker compose up -d
```

Update to a new release:

```bash
docker compose pull && docker compose up -d
```

Open http://localhost:8080 on the machine connected to the TV, and the same address (with the server's IP) on phones. Set `PUID`/`PGID` to your user (`id -u` / `id -g`) so the files in `config` and `library` belong to you.

### Folders

| Mount      | Contents |
|------------|----------|
| `/config`  | `config.json` (settings), `admin.json` (admin password hash, room password hash), `encore.db` (SQLite: library, rooms, queues), `models/` (Demucs weights about 80 MB and the word-timing model about 1.2 GB, both downloaded on first use), `backgrounds/` (your uploads), `cache/`, optional `cookies.txt` |
| `/library` | one folder per song: `instrumental.m4a`, `vocals.m4a` (or `.mp3`), `source.*`, `cover.jpg`, `video.mp4` |

### Environment

| Variable | Default | |
|---|---|---|
| `PUID` / `PGID` | `1000` | user the app runs as, owns the mounted folders |
| `PORT` | `8080` | |
| `ENCORE_ADMIN_PASSWORD` | | admin password for `/admin`. Without it, the first visit asks for one (stored as a hash in `/config/admin.json`) |
| `ENCORE_ROOM_CREATION` | `open` | who may start a room: `open` (everyone), `password` (needs the room password set in `/admin`) or `off` (only the admin) |
| `ENCORE_UPDATE_YTDLP` | `true` | update yt-dlp on every container start (YouTube changes often), skipped automatically without internet |
| `ENCORE_MODEL` | `htdemucs` | `htdemucs`, `htdemucs_ft` (about 4x slower, cleaner) or `mdx_extra` |
| `ENCORE_DEVICE` | `auto` | `auto`, `cpu`, `cuda` |
| `ENCORE_DOWNLOAD_VIDEO` | `true` | also fetch the music video as a background |
| `ENCORE_ALIGN_LYRICS` | `true` | time every word on the vocal track |
| `ENCORE_STEM_FORMAT` | `aac` | `aac` (`.m4a`, smaller) or `mp3` for newly processed songs |
| `ENCORE_STEM_BITRATE` | `160` | kbps of the instrumental stem, a mono vocal stem gets half |
| `ENCORE_MONO_VOCALS` | `true` | store the vocal stem in mono (half the size and phone memory) |
| `ENCORE_PRELOAD_NEXT` | `true` | download the next queued song while the current one plays |

Every key in `config.json` can be overridden the same way (`ENCORE_<KEY>`), and everything is editable in `/admin` under Settings.

### Admin

The first visit to Encore asks for an admin password (at least 8 characters), unless `ENCORE_ADMIN_PASSWORD` is set. The password opens `https://<your-encore>/admin`:

- **Rooms**: every room with its people, queue and what is playing. Rename it, give it a new code, change roles, remove people, remove songs from its queue, end it, or make your browser its stage ("Become the stage", for when the old screen lost its session).
- **Library**: lyrics, word timing, processing again with another model, deleting songs, and adding new ones. Rooms can only add songs and sing.
- **Settings**: who may start rooms (everyone, only with a room password, nobody), the stage defaults every room starts with, backgrounds, and processing.
- **System**: versions, storage, changing the admin password.

Forgot the password? Reset it, and the next visit to Encore asks for a new one (everyone signed in to `/admin` is signed out, rooms keep running):

```bash
docker exec encore python -m encore.admin reset
```

(`docker compose exec encore python -m encore.admin reset` with Compose. If `ENCORE_ADMIN_PASSWORD` is set, that password still applies: change or remove the variable instead.)

### Offline

Once songs are in the library, Encore works without internet: stems, covers, music videos and lyrics are stored locally and the web app is bundled. Phones only need the local network. Searching and adding new songs needs internet. Without a connection the container skips the yt-dlp update and starts in a few seconds.

### Install as an app

Encore is a Progressive Web App. Browsers only allow installing it and using it offline over **https** (or on `localhost`), so on your network put it behind a reverse proxy with a certificate:

- **Caddy**, **Nginx Proxy Manager**, **Traefik** or the reverse proxy you already run, pointing at `http://<encore-host>:8080`. A minimal Caddyfile: `karaoke.example.com { reverse_proxy encore:8080 }`.
- **Tailscale**: `tailscale serve --bg 8080` on the Encore host gives you `https://<host>.<tailnet>.ts.net` with a valid certificate, also on your phone.

Over plain http on a LAN address everything else works, only "Install" and "Save on this device" are missing.

Then:

- **Edge / Chrome (desktop)**: the install icon in the address bar, or the menu: Apps > Install Encore. Settings in Encore also has an Install button.
- **Android**: menu > Install app (or Add to Home screen).
- **iPhone / iPad**: Safari > Share > Add to Home Screen.

**Offline**: the app itself and the last known library open without a connection. Songs you save with "Save on this device" (song menu in the library) play fully offline, stems, cover, lyrics and word timing included, about 15 MB per song. Search, the queue and settings need the connection to Encore. Settings > This device shows what is stored and removes it.

### Rooms

The start page offers two things: **Start a room** turns this screen into a stage (it plays the music and shows the lyrics), **Join a room** takes the code of a room, typed or scanned with the phone's camera (the camera needs https).

A room shows a QR code, the join address (`https://<your-encore>/join`) and a code like `482 913` on its Room page and on the idle stage. Everyone in a room shares its queue; the library is shared by all rooms. Roles:

- **Host**: the screen that started the room. Everything an admin can do, plus renaming the room, a new code (earlier codes stop working, people who joined stay), the room's stage settings (vocal level at the start, background, lyrics size, auto-advance, countdown; everything else follows the admin's defaults) and ending the room.
- **Admin**: the remote for the stage (play, pause, skip, jump, vocals, volume, background), manages the queue (reorder, remove any song) and the people (roles, removing someone). The first person to join is admin.
- **Member**: adds songs (from the library or YouTube Music) and removes their own. Everyone after the first joins as member.

If a song fails to download or process (often YouTube blocking a download for a while), everyone in the room can try it again with the retry button in the queue or the song's menu. It continues where it failed; "Download again" in `/admin` fetches the audio anew.

Rooms, their queues and members are stored in SQLite and survive a restart. A room nobody uses for 24 hours (no request and no open connection) is removed with its queue. Who may start rooms is set in `/admin` (everyone, only with a room password, or only the admin).

Wrong codes are rate limited: 5 per 5 minutes per client address and 30 per 10 minutes across all clients (the second limit holds even if addresses are faked). That allows about 180 guesses an hour out of 1'000'000 codes; with ten open rooms, guessing one within 6 hours succeeds with a probability of roughly 1 %. When the global limit is reached, joining pauses until the window frees up; people who already joined are not affected.

Room control goes over a WebSocket at `/api/room/ws`, so a reverse proxy must pass WebSockets through (Caddy and Traefik do by default, in Nginx Proxy Manager switch on "Websockets Support"). For the per address limit the proxy should send `X-Forwarded-For`.

What is protected: everything in the API needs a room token or the admin session. The media files (stems, covers, music videos under `/media`) are plain files that anyone who can reach the server and knows a song's YouTube id can download. Keep Encore on your own network or behind a proxy with authentication if it is reachable from the internet.

### How long does a song take?

Download a few seconds, separation depends on the CPU: roughly 30 to 60 seconds for a 4 minute song on a recent desktop or Apple Silicon CPU, a few minutes on a small NAS or Raspberry Pi class device. With an NVIDIA GPU it is a few seconds. Songs are processed one after another, the library shows progress.

### NVIDIA GPU

The published image is CPU only (amd64 and arm64). For CUDA, build it yourself:

```bash
docker build --build-arg TORCH_INDEX=cu128 -t encore:cuda .
```

and uncomment the `deploy.resources` block in `docker-compose.yml`.

### Downloads failing?

YouTube sometimes asks for a sign in ("confirm you're not a bot"), especially from data centre IPs. Export your YouTube cookies in Netscape format (for example with a "cookies.txt" browser extension) and put the file at `/config/cookies.txt`. Keep `ENCORE_UPDATE_YTDLP=true`.

## Keyboard on the stage

| Key | |
|---|---|
| Space | play / pause |
| ← → | seek 5 s |
| ↑ ↓ | vocals ±10 % |
| `[` `]` | lyrics earlier / later (saved per song) |
| B | next background |
| N | next song in the queue |
| F | fullscreen |

## Development

```bash
# backend (Python 3.12)
cd backend
uv venv -p 3.12 .venv && source .venv/bin/activate
uv pip install -r requirements.txt torch torchaudio deno
ENCORE_CONFIG_DIR=../dev/config ENCORE_LIBRARY_DIR=../dev/library uvicorn encore.main:app --reload --port 8765

# frontend (proxies /api and /media to :8765)
cd frontend && npm install && npm run dev
```

`npm run build` writes the web app into `backend/encore/static`, which the backend serves.

Layout: `backend/encore` (FastAPI app: `main.py` routes, `worker.py` job pipeline, `ytm.py` YouTube Music, `lyrics.py` LRCLIB and LRC parsing, `align.py` word timing on the vocal stem, `rooms.py` rooms, roles, rate limits, expiry and WebSocket, `auth.py` admin password and sessions, `admin.py` the reset command, `separate.py` Demucs runner, `db.py` SQLite, `config.py` settings), `frontend/src` (React + Vite: `audio.ts` stem player, `components/Stage.tsx` player, `Lyrics.tsx`, `Background.tsx`, `room.ts` room client, `Root.tsx` start page and routing, `components/RoomPage.tsx` host view, `remote/RemoteApp.tsx` the phone remote, `admin/` the `/admin` pages, `i18n.ts` and `locales/` the translations).

Releases: pushing to `main` publishes `ghcr.io/<owner>/encore:edge`, a `v1.2.3` tag publishes `1.2.3`, `1.2` and `latest` ([workflow](.github/workflows/release.yml)).

## Notes

Encore is meant for private use with music you're allowed to use. Downloading from YouTube may be against YouTube's terms of service, check what applies to you. Lyrics belong to their rights holders; LRCLIB and YouTube Music are queried at runtime and nothing is redistributed.

Built with substantial help from an AI coding assistant (Claude).

License: MIT
