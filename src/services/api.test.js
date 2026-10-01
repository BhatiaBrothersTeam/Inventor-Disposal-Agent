import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { apiFetch, AUTH_EXPIRED_EVENT } from './api';

function mockJsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => body,
  };
}

describe('apiFetch', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the parsed JSON body on a successful response', async () => {
    fetch.mockResolvedValueOnce(mockJsonResponse(200, { hello: 'world' }));
    const result = await apiFetch('/whatever');
    expect(result).toEqual({ hello: 'world' });
  });

  it('throws a real Error instead of returning a fabricated success value on failure', async () => {
    fetch.mockResolvedValueOnce(mockJsonResponse(500, { detail: 'Something broke' }));
    await expect(apiFetch('/inventory', { method: 'POST', body: { item: 'x' } })).rejects.toThrow(
      'Something broke',
    );
  });

  it('throws a clear error when the network request itself fails', async () => {
    fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(apiFetch('/inventory')).rejects.toThrow(/unable to reach the server/i);
  });

  it('clears stored auth and dispatches AUTH_EXPIRED_EVENT on a 401', async () => {
    localStorage.setItem('inventory.auth.token', 'stale-token');
    localStorage.setItem('inventory.auth.user', JSON.stringify({ id: 1 }));
    fetch.mockResolvedValueOnce(mockJsonResponse(401, { detail: 'Invalid or expired token' }));

    const handler = vi.fn();
    window.addEventListener(AUTH_EXPIRED_EVENT, handler);

    await expect(apiFetch('/me')).rejects.toThrow();

    expect(handler).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('inventory.auth.token')).toBeNull();
    expect(localStorage.getItem('inventory.auth.user')).toBeNull();

    window.removeEventListener(AUTH_EXPIRED_EVENT, handler);
  });

  it('sends cookies instead of the stored token', async () => {
    localStorage.setItem('inventory.auth.token', 'my-token');
    fetch.mockResolvedValueOnce(mockJsonResponse(200, {}));

    await apiFetch('/me');

    const [, options] = fetch.mock.calls[0];
    expect(options.credentials).toBe('include');
    expect(options.headers.Authorization).toBeUndefined();
  });
});
