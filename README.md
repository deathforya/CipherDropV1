# CipherDrop

Peer-to-peer encrypted file sharing built with React, Express, Socket.IO signaling, WebRTC DataChannels, and Web Crypto (ECDH P-256 + AES-256-GCM).

## Run locally

Install Node.js and npm. In two terminals:

```sh
cd server
npm ci
npm start
```

```sh
cd client
npm ci
npm start
```

Open http://localhost:3000. The signaling server defaults to http://localhost:5000.

## Host on Render

Deploy the repository as a Node web service from the repository root. Express serves the React build, API, and Socket.IO on the same HTTPS origin.

| Setting | Value |
| --- | --- |
| Build command | `npm ci --prefix server --omit=dev && npm ci --prefix client && npm run build --prefix client` |
| Start command | `npm start --prefix server` |
| Environment variable | `SERVE_CLIENT=true` |
| Health check path | `/api/health` |

For separate frontend and backend hosts, set `REACT_APP_API_URL` to the backend URL when building the client and set `CORS_ORIGIN` to the frontend origin on the server.

## Cloudflare TURN

Create a [Cloudflare Realtime TURN key](https://developers.cloudflare.com/realtime/turn/generate-credentials/). Add its ID as `CF_TURN_KEY_ID` and its secret as `CF_TURN_API_TOKEN` in the hosting provider's environment settings, or in `server/.env` for local development. See [server/.env.example](server/.env.example).

CipherDrop tries a direct connection using STUN first. If it needs a relay, each peer in the paired session requests temporary credentials over Socket.IO. Credentials expire after one hour by default. Set `CF_TURN_TTL_SECONDS` to adjust the lifetime for your expected transfer duration.

Without Cloudflare credentials, direct connections remain available. Existing self-hosted deployments can also use `TURN_URLS`, `TURN_USERNAME`, and `TURN_CREDENTIAL` for a static TURN fallback.

## Tests

```sh
cd server
npm test
```

```sh
cd client
npm test -- --watchAll=false
```
