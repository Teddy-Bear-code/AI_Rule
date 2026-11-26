---
description: NestJS gotchas: class-validator decorator order scrambles error messages, Swagger generic responses do not work, where to import mapped-types from, mixing Express 4/5 and wildcard route syntax
---

# NestJS / class-validator / Swagger Gotchas

> Entry format: see [README.md](README.md). File limit: 150 lines.

### class-validator decorators run bottom to top

- **Symptom**: the field was left empty, but the user sees "Name must be at most 50 characters"
- **Cause**: when all three rules fail, `MaxLength` at the bottom runs first, and its message comes first
  ```ts
  @IsString()
  @IsNotEmpty({ message: 'Name is required' })
  @MaxLength(50, { message: 'Name must be at most 50 characters' })
  name!: string;
  ```
- **Fix**: write a custom validation exception factory that ignores decorator order and ranks errors as "missing > wrong format > too long"; when you add a new validation type, add it to the priority table

### Swagger generic responses do not work

- **Symptom**: the response schema in Swagger is empty or wrong
- **Cause**: TypeScript generics are erased at runtime, so `type: ApiResponse<Dto>` has no effect
- **Fix**: use a shared helper built on `allOf` + `getSchemaPath` (see [api-conventions.md](../backend/api-conventions.md))

### `PartialType` / `PickType` imported from the wrong package

- **Symptom**: DTO fields are missing in Swagger, or required / optional is shown wrong
- **Fix**: import from `@nestjs/swagger`, not `@nestjs/mapped-types`

### Mixing Express 4 / 5

- **Symptom**: middleware behaves oddly, or a wildcard route throws a syntax error
- **Cause**: newer `@nestjs/platform-express` ships with Express 5, but Express 4 is installed at the top level, and other packages' `require('express')` resolves to the top-level one; Express 5's path-to-regexp v8 does not accept a bare `*`
- **Fix**: align on one major version; write wildcard routes as `/api/{*rest}`
- **How to tell**: `require.resolve('express/package.json', { paths: [<package-path>] })` shows which version actually resolves
