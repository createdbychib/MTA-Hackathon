/** A client error with an HTTP status (4xx). Messages are safe to show to the trader. */
export class RequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
