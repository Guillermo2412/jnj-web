export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export const errorText = (error: unknown) => error instanceof ApiError ? error.message : 'No pudimos conectar. Revisa tu conexión e inténtalo de nuevo.';
export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch('/api/' + path, {
    method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.message || 'Ocurrió un error. Inténtalo de nuevo.');
  return data;
}
export function upload(form: FormData, key: string, change: (value: number) => void, query = '') {
  return new Promise<{ submitted: boolean; used: number; photoLimit: number }>((resolve, reject) => {
    const req = new XMLHttpRequest();
    req.open('POST', '/api/participant' + query);
    req.responseType = 'json';
    req.timeout = 300000;
    req.setRequestHeader('Idempotency-Key', key);
    req.upload.onprogress = event => { if (event.lengthComputable) change(Math.round(100 * event.loaded / event.total)); };
    req.onload = () => {
      if (req.status === 200 && typeof req.response?.submitted === 'boolean') resolve(req.response);
      else reject(new ApiError(req.status, req.response?.message || 'No pudimos completar el envío. Inténtalo de nuevo.'));
    };
    req.onerror = req.ontimeout = () => reject(new ApiError(0, 'Se interrumpió la conexión. Tu foto sigue lista para reintentar.'));
    req.send(form);
  });
}
