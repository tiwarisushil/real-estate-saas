export class ApiError extends Error {
  status: number;
  /**
   * Machine-readable context for errors the client has to act on rather than just show —
   * a 409 refusing to disable someone carries the workload the caller now has to place.
   */
  details?: Record<string, unknown>;

  constructor(status: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.details = details;
  }
}
