# Inventory Dashboard

React frontend (Vite) with a FastAPI backend connected to PostgreSQL.

## Project Structure

- `src/`: React application
- `server/main.py`: FastAPI backend and shared handlers
- `server/routers/`: API route registrations
- `server/.env.example`: backend environment template
- `server/requirements.txt`: Python dependencies

See [Architecture](docs/architecture.md) for the application layout.

## Prerequisites

- Node.js 18+
- Python 3.10+
- PostgreSQL

## Frontend Setup

1. Install dependencies:

```bash
npm install
```

2. Start the frontend:

```bash
npm run dev
```

Frontend runs on `http://localhost:5173` by default.

## Backend Setup (FastAPI)

1. Open a terminal in `server/`.
2. Create and activate a virtual environment.

Windows PowerShell:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
```

3. Install backend dependencies:

```bash
pip install -r requirements.txt
```

4. Copy `server/.env.example` to `server/.env` and set database credentials, a provider API key, `LLM_MODEL`, and a long random `JWT_SECRET`. The example contains placeholders only. `server/.env` is gitignored.

```env
LLM_MODEL=your_provider/model_here
JWT_SECRET=your_long_random_secret_here
JWT_EXPIRE_MINUTES=120
```
5. Start the backend:

```bash
uvicorn main:app --reload --http h11 --host 127.0.0.1 --port 8001
```

Backend runs on `http://127.0.0.1:8001`.

## API Base URL

Set `VITE_API_URL` to override the API URL. Otherwise the frontend uses
`http://<current-hostname>:8001/api`. The frontend and API must be served over
HTTPS for the Secure session cookie to work in browsers; configure `FRONTEND_ORIGIN`
for the frontend's origin. In local development, browsers also permit Secure cookies
on `localhost` (use the same hostname for frontend and API).

## Authentication and Role Access

The app now uses a shared login page and role-aware access controls.

Core authentication endpoints:

- `POST /api/register` is disabled (403); administrators create accounts through the user-management API.
- `POST /api/login` with `{ email, password }`
- `POST /api/logout` clears the session cookie.

Login returns the authenticated user and sets a Secure, httpOnly, SameSite=Strict
JWT cookie. Demo users are not seeded automatically, including outside `ENV=local`.

The login form expects an email address. Additional users must be created by an administrator.

Behavior:

- Users authenticate on `/login`.
- Backend validates credentials and returns role + permissions. `JWT_SECRET` and
	`JWT_EXPIRE_MINUTES` configure the session lifetime.
- Frontend redirects authenticated users to `/dashboard` and shows role-specific modules only.
- Unauthorized routes are blocked and redirected to an access denied page.

`GET /api/health` always reports 200; `GET /api/ready` checks PostgreSQL and
returns 503 when the pool is unavailable.
