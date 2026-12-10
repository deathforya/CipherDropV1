# CipherDrop

Peer-to-peer file sharing with a React frontend, an Express/Socket.IO signaling server, and WebRTC. Imported from [CipherDrop V2](https://github.com/Ritikguru41/ciphardropv2).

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

Open http://localhost:3000. The signaling server defaults to http://localhost:5000. For a different backend, set `REACT_APP_API_URL` before starting or building the frontend.

Localhost works with browser Web Crypto without a custom TLS certificate. Remote deployments need HTTPS and may need a TURN relay for WebRTC connectivity. Do not commit secrets or private keys.

Dependencies are installed from the committed lockfiles; `node_modules` is intentionally excluded.
