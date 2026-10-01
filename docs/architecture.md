# Architecture

[Back to README](../README.md)

The Vite/React frontend in `src/` calls the FastAPI backend at `/api` through
`src/services/api.js`. FastAPI starts in `server/main.py`; route registrations
are grouped under `server/routers/` (auth, chat, agents, inventory, admin).
The backend uses PostgreSQL through `server/db.py` and runs SQL migrations on
startup. Agent logic lives in `server/agents/`.

Login sets an httpOnly, Secure, SameSite=Strict JWT cookie. Browser API calls
send credentials; `/api/me` restores the session and `/api/logout` clears it.
`/api/health` is a liveness probe and `/api/ready` checks the database pool.