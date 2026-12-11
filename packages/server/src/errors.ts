import { Schema } from "effect";

export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {
  cause: Schema.Defect(),
}) {}

export class NotFoundError extends Schema.TaggedError<NotFoundError>()("NotFoundError", {
  message: Schema.String,
}) {}

export class UnauthorizedError extends Schema.TaggedError<UnauthorizedError>()(
  "UnauthorizedError",
  { message: Schema.String },
) {}

export class BadRequestError extends Schema.TaggedError<BadRequestError>()("BadRequestError", {
  message: Schema.String,
}) {}

export class ConflictError extends Schema.TaggedError<ConflictError>()("ConflictError", {
  message: Schema.String,
}) {}

/** A replayed `X-Line-Retry-Key`: LINE answers 409 with the first request's ID. */
export class RetryKeyAcceptedError extends Schema.TaggedError<RetryKeyAcceptedError>()(
  "RetryKeyAcceptedError",
  { acceptedRequestId: Schema.String },
) {}
