# Inventory Dashboard

React frontend (Vite) with a FastAPI backend connected to PostgreSQL.

## Project Structure

- `src/`: React application
- `server/main.py`: FastAPI backend
- `server/.env`: backend environment variables
- `server/requirements.txt`: Python dependencies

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

4. Ensure `server/.env` has DB credentials and LLM settings:

```env
LLM_MODEL=claude-3-5-sonnet-20241022
ANTHROPIC_API_KEY=your_anthropic_key_here
JWT_SECRET=your_long_random_secret_here
JWT_EXPIRE_MINUTES=120
# or use an OpenAI model instead:
# LLM_MODEL=gpt-4o-mini
# OPENAI_API_KEY=your_openai_key_here
```
5. Start the backend:

```bash
uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

Backend runs on `http://127.0.0.1:8000`.

## API Base URL

The frontend uses:

`http://127.0.0.1:8000/api`

No frontend API URL changes are needed after this migration.

## Authentication and Role Access

The app now uses a shared login page and role-aware access controls.

Core authentication endpoints:

- `POST /api/register` with `{ name, email, password }`
- `POST /api/login` with `{ email, password }`

Both endpoints return a JWT access token and authenticated user payload.

Default demo credentials:

- `admin / Admin@123` (System Administrator)
- `manager / Manager@123` (Operations Manager)
- `analyst / Analyst@123` (Sales Analyst)
- `operator / Operator@123` (Inventory Operator)

Behavior:

- Users authenticate on `/login`.
- Backend validates credentials and returns role + permissions.
- Frontend redirects authenticated users to `/dashboard` and shows role-specific modules only.
- Unauthorized routes are blocked and redirected to an access denied page.

Optional environment variables for auth token behavior in `server/.env`:

```env
AUTH_SECRET=change_this_secret_in_production
AUTH_TOKEN_TTL_SECONDS=28800
```
