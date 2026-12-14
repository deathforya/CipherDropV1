# CipherDrop

Peer-to-peer encrypted file sharing built with React, Express, Socket.IO signaling, WebRTC DataChannels, and Web Crypto (ECDH P-256 + AES-256-GCM)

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

## Host on Render.

Deploy the repository as a Node web service from the repository root. Express serves the React build, API, and Socket.IO on the same HTTPS origin.

| Setting | Value |
| --- | --- |
| Build command | `npm ci --prefix server --omit=dev && npm ci --prefix client && npm run build --prefix client` |
| Start command | `npm start --prefix server` |
| Environment variable | `SERVE_CLIENT=true` |
| Health check path | `/api/health` |

For separate frontend and backend hosts, set `REACT_APP_API_URL` to the backend URL when building the client and set `CORS_ORIGIN` to the frontend origin on the server.

## Direct connections

CipherDrop gathers local and STUN-discovered addresses in the same direct connection attempt, then tries configured TURN if needed. The signaling server exchanges setup messages, and file data travels through the WebRTC DataChannel between peers. On networks that block all direct paths, try a shared Wi-Fi network or switch networks.

Set `METERED_TURN_DOMAIN` and `METERED_TURN_API_KEY` on the server to enable Metered TURN as the final fallback. Use the API key for an individual TURN credential from the Metered dashboard. Paired peers receive the relay configuration only when they reach that fallback. File data on the relay is still encrypted by the sending browser.

## Tests

```sh
cd server
npm test
```

```sh
cd client
npm test -- --watchAll=false
```

## Project collaborators

<a href="https://github.com/harshrvaidya"><img src="https://github.com/harshrvaidya.png?size=80" width="64" height="64" alt="harshrvaidya"></a> <a href="https://github.com/Ritikguru41"><img src="https://github.com/Ritikguru41.png?size=80" width="64" height="64" alt="Ritikguru41"></a> <a href="https://github.com/satvik1205"><img src="https://github.com/satvik1205.png?size=80" width="64" height="64" alt="satvik1205"></a> <a href="https://github.com/yashdevcode04"><img src="https://github.com/yashdevcode04.png?size=80" width="64" height="64" alt="yashdevcode04"></a>

[@harshrvaidya](https://github.com/harshrvaidya) · [@Ritikguru41](https://github.com/Ritikguru41) · [@satvik1205](https://github.com/satvik1205) · [@yashdevcode04](https://github.com/yashdevcode04)

## Transfer reliability and security

- Receiver uses temporary origin-private disk storage for payloads of 16 MiB or more where supported, with an in-memory Blob fallback. Temporary data is removed on normal cancellation or exit; a browser crash can leave local temporary files behind.
- Sender applies receiver-byte flow control when the receiving client supports it.
- Sender joins require a private token returned by session creation; update both frontend and backend together.
- Session endpoints and socket joins are rate limited. If the server is behind exactly one trusted reverse proxy, configure TRUST_PROXY_HOPS=1 only after confirming the proxy overwrites or safely appends forwarding headers. Otherwise limits use the direct peer address.
- Interrupted transfers still require retry; durable resume and encrypted signaling metadata are not implemented.

All newly sent files, including single-file transfers, use an encrypted manifest. The signaling service sees the generic payload name, batch MIME type and total byte size, not individual filenames or MIME types. The receiver validates a versioned SHA-256 hash chain over fixed 1 MiB payload blocks before acknowledging completion. This is not a conventional SHA-256 file checksum. Both peers must update together.
