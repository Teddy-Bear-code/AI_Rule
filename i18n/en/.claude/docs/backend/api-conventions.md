# API Conventions (response format, errors, pagination, Swagger)

## 1. Paths and methods

- Prefix: [FILL IN: e.g. `/api/v1`]
- Resource names: plural, kebab-case: `/orders`, `/purchase-orders`
- Sub-resources: `/orders/:id/payments`
- Explicit actions (not plain CRUD) use `POST /:id/<verb>`: `/:id/cancel`, `/:id/archive`, `/:id/submit`

| Method | Use | Success status | Needs Idempotency Key |
|---|---|---|---|
| GET | Query | 200 | No |
| POST | Create / run an action | 201 (create) / 200 (action) | **Yes** |
| PATCH | Partial update | 200 | **Yes** |
| PUT | Full replace (rarely used) | 200 | **Yes** |
| DELETE | Delete (soft delete) | 200 | **Yes** |

## 2. Response format (wrapped globally by an interceptor / filter)

Controllers **return only data**; do not build `{ success, data }` yourself. One API must not return more than one shape.

```jsonc
// Success
{ "success": true, "data": { }, "message": "OK" }

// Failure
{
  "success": false,
  "data": null,
  "message": "Payment amount exceeds the unpaid balance", // message the user can understand
  "error": {
    "code": "ORDER_OVER_PAID",                // for frontend checks, UPPER_SNAKE_CASE
    "details": { "remaining": "300.00" }      // optional
  },
  "requestId": "b3f1..."                      // matches the backend log
}
```

[FILL IN: if the project already uses a different format, follow the actual format and rewrite this section]

## 3. Error status codes

| Status | When to use | Example code |
|---|---|---|
| 400 | Bad format (DTO validation failed) | `VALIDATION_FAILED` (details lists field errors) |
| 401 | Not logged in, token expired | `UNAUTHENTICATED` |
| 403 | Logged in but no permission | `FORBIDDEN` |
| 404 | Record does not exist (or does not belong to this user / tenant) | `NOT_FOUND` |
| 409 | Version conflict, duplicate, idempotency key conflict | `VERSION_CONFLICT`, `DUPLICATE`, `IDEMPOTENCY_KEY_REUSED` |
| 422 | Format is valid but a business rule does not allow it | `ORDER_OVER_PAID` |
| 500 | Unexpected error (message has no internal details) | `INTERNAL_ERROR` |

400 details format (the frontend can map it directly to form fields):

```json
{ "code": "VALIDATION_FAILED", "details": { "fields": { "amount": ["Amount must be greater than 0"] } } }
```

## 4. Pagination, sorting, filtering

| Param | Type | Default | Description |
|---|---|---|---|
| `page` | int ≥1 | 1 | Page number |
| `limit` | int 1–100 | 20 | Items per page |
| `sort` | string | Defined per endpoint | `field:asc\|desc`; whitelisted fields only |
| `dateFrom` / `dateTo` | `YYYY-MM-DD` | Defined per endpoint | **Both ends inclusive** |
| `q` | string | — | Keyword search |

Response data:

```json
{ "items": [], "page": 1, "limit": 20, "total": 135, "totalPages": 7 }
```

- Map sort fields to SQL columns through a whitelist; **never** concatenate the query string into `ORDER BY`
- Sorting needs a stable secondary key (usually `id`) so rows are not duplicated or skipped across pages

## 5. How to write Swagger (OpenAPI)

```ts
@ApiTags('Orders')
@ApiBearerAuth()
@Controller('orders')
export class OrdersController {
  @Post()
  @RequirePermissions('orders.create')
  @ApiOperation({
    summary: 'Create order',
    description: 'Requires permission orders.create. Resending with the same X-Idempotency-Key returns the first result.',
  })
  @ApiHeader({ name: 'X-Idempotency-Key', required: true, description: 'UUID v4; reuse the same value on retry' })
  @ApiCreatedResponse(wrapped(OrderDto))
  @ApiBadRequestResponse(errorSchema)
  @ApiUnauthorizedResponse(errorSchema)
  @ApiForbiddenResponse(errorSchema)
  @ApiUnprocessableEntityResponse(errorSchema)
  create(@Body() dto: CreateOrderDto) { /* ... */ }
}
```

- **Generic responses**: TypeScript generics are erased at runtime, so **do not** write `type: ApiResponseDto<OrderDto>`. Build a shared helper in `common/swagger/` that uses `allOf` + `getSchemaPath` to produce `wrapped(Dto)` / `wrappedArray(Dto)` / `wrappedPage(Dto)`
- **DTO fields**:
  - Required: `@ApiProperty`; optional: `@ApiPropertyOptional`, consistent with `@IsOptional()`
  - enum: `@ApiProperty({ enum: OrderStatus, enumName: 'OrderStatus', description: 'pending=awaiting payment, paid=paid, cancelled=cancelled' })`
  - Array: `@ApiProperty({ type: [ItemDto] })`
  - Money amount: `@ApiProperty({ type: String, example: '1250.00', description: 'Money amount, string, up to 2 decimal places' })`
  - Date: `@ApiProperty({ type: String, format: 'date', example: '2026-11-19' })`
- File upload: `@ApiConsumes('multipart/form-data')` + body schema; state the size limit and allowed formats
- For important operations, write the business limits in description: whether resending is allowed, which permission is needed, whether data is overwritten

## 6. New endpoint checklist

- [ ] Controller does only I/O; logic lives in the service
- [ ] Permission decorator attached; public endpoints explicitly marked
- [ ] Data scope conditions (user / tenant)
- [ ] Write endpoints: idempotency, optimistic lock (updates), transaction, audit log
- [ ] DTO validation rules match Swagger
- [ ] Error responses are documented; business errors have a `code` and a user-facing message
- [ ] Receiving files, calling external programs: follow [file-handling.md](file-handling.md); login, webhooks, rate limiting: follow [web-security.md](web-security.md)
- [ ] Lists have pagination, a sort whitelist, and a stable secondary key
- [ ] Run `pnpm gen:api`; every frontend app builds
- [ ] Test with curl + read the log

## 7. Long-lived connections (SSE / WebSocket)

- The server sends a heartbeat at a fixed interval (e.g. 15 seconds); the client treats the connection as dropped if it receives no data for about 3 times that interval
- Handle "disconnected" and "failed" separately: if the server is still producing the result when the connection drops, resume after reconnecting; do not charge again or resend
- Origin (real project): a half-open TCP connection produced no error at all, and the loading spinner on screen kept spinning forever
