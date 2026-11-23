---
description: NestJS 的坑：class-validator 裝飾器執行順序造成錯誤訊息錯亂、Swagger 泛型回應不生效、mapped-types 從哪裡 import、Express 4/5 混用與萬用路由語法
---

# NestJS / class-validator / Swagger 的坑

> 新增格式見 [README.md](README.md)。本檔上限 150 行。

### class-validator 裝飾器由下往上執行

- **症狀**：欄位完全沒填，使用者卻看到「姓名不得超過 50 字」
- **原因**：三個規則都失敗時，排在最下面的 `MaxLength` 先執行、訊息排最前面
  ```ts
  @IsString()
  @IsNotEmpty({ message: '姓名為必填' })
  @MaxLength(50, { message: '姓名不得超過 50 字' })
  name!: string;
  ```
- **解法**：自訂 validation exception factory，不看順序，改用「沒填 > 格式不對 > 長度超過」排序；新增驗證類型時要補進優先順序表

### Swagger 泛型回應不生效

- **症狀**：Swagger 上的 response schema 是空的或錯的
- **原因**：TypeScript 泛型在 runtime 被抹掉，`type: ApiResponse<Dto>` 沒有作用
- **解法**：用 `allOf` + `getSchemaPath` 的共用 helper（見 [api-conventions.md](../backend/api-conventions.md)）

### `PartialType` / `PickType` 從錯的套件 import

- **症狀**：Swagger 上 DTO 欄位不見或必填 / 選填錯誤
- **解法**：從 `@nestjs/swagger` import，不是 `@nestjs/mapped-types`

### Express 4 / 5 混用

- **症狀**：中介軟體行為怪異，或萬用路由直接拋語法錯誤
- **原因**：`@nestjs/platform-express` 新版內建 Express 5，但頂層裝的是 Express 4，其他套件 `require('express')` 解析到頂層那個；Express 5 的 path-to-regexp v8 不接受單獨的 `*`
- **解法**：統一到同一個主版本；萬用路由寫 `/api/{*rest}`
- **判斷方式**：`require.resolve('express/package.json', { paths: [<套件路徑>] })` 看實際解析到哪個版本
