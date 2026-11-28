// Same-origin API client. The Vite dev server (and the production reverse proxy) route /api to FastAPI,
// so no host is hardcoded. Cookies are HttpOnly; state-changing requests carry the CSRF header.

export class ApiError extends Error {
  status: number;
  code: string;
  body: any;
  constructor(status: number, code: string, detail: string, body: any) {
    super(detail);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

const CSRF = { "X-Requested-With": "DataNexus" };

export async function api<T = any>(path: string, opts: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json", ...(opts.headers as Record<string, string>) };
  const method = (opts.method ?? "GET").toUpperCase();
  if (method !== "GET") Object.assign(headers, CSRF);
  let body = opts.body;
  if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
  }
  const res = await fetch(path, { ...opts, method, headers, body, credentials: "same-origin" });
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get("content-type") ?? "";
  const data = ct.includes("json") ? await res.json() : await res.text();
  if (!res.ok) {
    const d = typeof data === "object" && data ? data : {};
    throw new ApiError(res.status, d.code ?? "error", d.detail ?? `Request failed (${res.status})`, d);
  }
  return data as T;
}

export function idemKey(): string {
  return crypto.randomUUID();
}

/** Multipart upload with real progress + cancellation (XHR is the only browser API with upload progress). */
export function uploadFile(file: File, onProgress: (p: number) => void): { promise: Promise<any>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<any>((resolve, reject) => {
    xhr.open("POST", "/api/v1/documents");
    xhr.setRequestHeader("X-Requested-With", "DataNexus");
    xhr.setRequestHeader("Accept", "application/json");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let data: any = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* non-JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, data.code ?? "error", data.detail ?? `Upload failed (${xhr.status})`, data));
    };
    xhr.onerror = () => reject(new ApiError(0, "network", "Network error during upload", {}));
    xhr.onabort = () => reject(new ApiError(0, "aborted", "Upload cancelled", {}));
    const fd = new FormData();
    fd.append("files", file, file.name);
    xhr.send(fd);
  });
  return { promise, abort: () => xhr.abort() };
}

export function fmtBytes(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function fmtTime(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
}
