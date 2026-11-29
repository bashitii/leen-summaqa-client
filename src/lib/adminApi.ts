// Admin-side API helper: keeps the login tokens, attaches them to every request, refreshes once if they expired.
// NOTE: tokens live in localStorage for simplicity. Fine for a small admin; a hardened version would use httpOnly cookies.
const BASE = (import.meta.env.VITE_API_URL as string | undefined) || '/api';
const K = 'leen_admin_tokens';
type Tokens = { access: string; refresh: string };
export const tokens = {
  get: (): Tokens | null => { try { return JSON.parse(localStorage.getItem(K) || 'null'); } catch { return null; } },
  set: (t: Tokens) => localStorage.setItem(K, JSON.stringify(t)),
  clear: () => localStorage.removeItem(K),
};

async function send(path: string, init: RequestInit, retry = true): Promise<Response> {
  const t = tokens.get();
  const res = await fetch(BASE + path, { ...init, headers: { ...(init.headers as object), ...(t ? { Authorization: `Bearer ${t.access}` } : {}) } });
  if (res.status === 401 && retry && t?.refresh) {                       // access token expired -> try the refresh token once
    const r = await fetch(BASE + '/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: t.refresh }) });
    if (r.ok) { const j = await r.json(); tokens.set({ access: j.access_token, refresh: j.refresh_token }); return send(path, init, false); }
    tokens.clear();
  }
  return res;
}
// Despite the name this is the generic "signed-in API call" used by customers AND admins.
export async function adminApi<T>(path: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}): Promise<T> {
  const res = await send(path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...extra }, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error ?? 'Request failed'); }
  return res.status === 204 ? (undefined as T) : res.json();
}
export async function adminLogin(email: string, password: string) {
  const res = await fetch(BASE + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  if (!res.ok) throw new Error('Invalid email or password');
  const j = await res.json(); tokens.set({ access: j.access_token, refresh: j.refresh_token });
}

// Shrink big camera photos in the browser BEFORE uploading (max 2000px) so the upload is fast and fits the server's 8 MB limit.
// The SERVER then makes the small WebP versions (480/960/1600px), so this works in every browser.
async function shrink(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file); const k = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const g = c.getContext('2d')!; g.drawImage(bmp, 0, 0, c.width, c.height);
    const webp = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/webp', 0.85));
    if (webp && webp.type === 'image/webp') return webp;                 // most browsers
    // Safari cannot create WebP files. A small original goes up as it is (the server converts it and keeps any transparency).
    if (file.size <= 7 * 1024 * 1024) return file;
    // A big original: a 2000px JPEG on a white background keeps the upload under the server's limit.
    g.globalCompositeOperation = 'destination-over'; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    return (await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.9))) ?? file;
  } catch { return file; }
}
export async function uploadImage(file: File, bucket: 'products' | 'campaigns' | 'editorial' | 'branding' = 'products'): Promise<string> {
  const blob = await shrink(file);
  const res = await send(`/admin/uploads?bucket=${bucket}`, { method: 'POST', headers: { 'Content-Type': blob.type || file.type }, body: blob });
  if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error ?? 'Upload failed'); }
  return (await res.json()).url as string;                 // the 1600px version is the address saved in the database
}
