/** Transport-neutral sync error. `status` 0 means the network failed (offline, DNS, TLS, server down). */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export const isNetworkError = (e: unknown) => e instanceof ApiError && e.status === 0;
