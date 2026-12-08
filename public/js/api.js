// Thin fetch wrapper. Throws ApiError with the server's error code.

export class ApiError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

async function call(method, path, body) {
  let res;
  try {
    res = await fetch('/api' + path, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined || method !== 'GET' ? { 'Content-Type': 'application/json', 'X-Qtatie': '1' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'offline');
  }
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || 'server_error');
  return data;
}

export const api = {
  me: () => call('GET', '/me'),
  saveMe: body => call('POST', '/me', body),
  deleteMe: () => call('DELETE', '/me'),
  logout: () => call('POST', '/logout'),
  linkCode: () => call('POST', '/me/link-code'),
  link: code => call('POST', '/link', { code }),
  recoveryCode: () => call('POST', '/me/recovery'),
  recover: code => call('POST', '/recover', { code }),
  createGroup: body => call('POST', '/groups', body),
  snapshot: gid => call('GET', `/groups/${gid}`),
  rev: gid => call('GET', `/groups/${gid}/rev`),
  op: (gid, op, data) => call('POST', `/groups/${gid}/op`, { op, data }),
  joinPreview: code => call('GET', `/join/${encodeURIComponent(code)}`),
  join: (code, body) => call('POST', `/join/${encodeURIComponent(code)}`, body || {}),
  publicView: tok => call('GET', `/public/${encodeURIComponent(tok)}`),
};

/** 16-char id the server accepts for idempotent creates (safe to retry). */
export function newId() {
  const a = '0123456789abcdefghijklmnopqrstuvwxyz';
  const b = crypto.getRandomValues(new Uint8Array(16));
  let s = '';
  for (const x of b) s += a[x % 36];
  return s;
}
