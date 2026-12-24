/** Browser helpers for the JSON API: `{ error: { code, message } }` → ApiClientError. */
export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

export async function errorFromResponse(res: Response): Promise<ApiClientError> {
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string } };
    if (body?.error?.message) return new ApiClientError(res.status, body.error.code ?? "error", body.error.message);
  } catch {
    // not JSON
  }
  if (res.status === 401) return new ApiClientError(401, "unauthorized", "Your session has ended. Sign in again.");
  if (res.status === 413) return new ApiClientError(413, "too_large", "The file is too large.");
  return new ApiClientError(res.status, "http_error", `Request failed (${res.status}).`);
}

export async function apiFetch<T = unknown>(input: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const res = await fetch(input, {
    ...rest,
    headers: { ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...rest.headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  if (!res.ok) throw await errorFromResponse(res);
  return (res.status === 204 ? null : await res.json()) as T;
}
