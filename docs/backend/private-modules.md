# 私有模块拼装机制设计真源

> TASK-20261024-04 的架构真源。主仓库开源化拆分的权威规范：兄弟私有仓库、构建期拼装、模块声明强制配对。

## 1. 目标与拓扑

主仓库保持可开源（不含反多开等私密实现），私密子系统独立存放于兄弟私有仓库 `DaoHua-Private`：

```
<工作区>/
  DaoHua/           主仓库（开源；只保留中性接口与开源默认实现）
  DaoHua-Private/   私有仓库（反多开前后端实现与私有测试）
```

不注册 submodule、不发布私有 NuGet/npm 包：主仓库 Git 内对私有仓库零引用痕迹。拼装遵循「**存在即完整，缺失即开源**」——构建工具探测兄弟目录（后端 `DaoHuaPrivateRoot` MSBuild 属性，默认 `$(仓库根)../DaoHua-Private`；前端探测 `frontend/src/private-impl/` 挂载点），探测结果决定两种口径之一：

| 口径 | 后端 | 前端 | 行为 |
| --- | --- | --- | --- |
| 开源 | 不注入私有源码，`OpenHelloAdmissionHook` 生效 | `private/impl.ts` = stub | 通用注册保护与默认会话管理 |
| 完整 | 私有源码编入 `DaoHua.Server.Clean` 程序集 | vite alias 重定向到私有实现 | 扩展准入 + 模块声明强制 |

## 2. 服务端拼装

- **注入机制**：`Server.Clean.csproj` 以 `DaoHuaPrivateRoot` 属性条件 `Compile Include="$(DaoHuaPrivateRoot)/server/**/*.cs"` 把私有源码编进 `DaoHua.Server.Clean` 程序集（该工程本就显式列举 Compile 项）；私有代码与主仓库类型同程序集，零循环引用、无需接口桥接膨胀。
- **扩展点**（主仓库 `src/Server/Clean/Admission/`，开源可见且中性）：
  - `ILoginAdmission` / `IAdmissionLease`：登录扩展及握手准备，复核通过后才提交；默认 `OpenLoginAdmission` 不附加限制。
  - `IHelloAdmissionHook`：提供握手准入、会话释放与客户端配置接口。
  - `HelloAdmissionVerdict`：裁决结果含踢线通知字段（错误码/文案/关闭码由实现提供，主仓库不持有任何防线常量）。
  - `OpenHelloAdmissionHook`：默认开放语义——无条件放行、`SessionRegistry.TryAdd` 登记首会话（广播与运维可见性）、同账号后续连接静默共存。
  - `IHostModuleStartup` + `HostModuleDiscovery`：`Program.cs` 启动期反射发现注入程序集内的模块装配入口，由私有模块注册覆盖默认钩子。
- **协议**：`HelloRequest.ModuleDeclaration`（可选，中性字段）。完整版后端在准入内**无条件**校验（与策略开关无关）：缺失或不匹配 → 关闭码 **4010** 拒绝（`common.net.dedicatedClientRequired`），保证「完整后端拒绝开源前端」。开源后端忽略该字段。前端 stub 恒上报 null。
- **关闭码占用**：4001-4004 鉴权、4005-4008 准入扩展保留、4009 慢消费者（主仓库）、**4010 专用客户端要求**、4011 运维踢线（主仓库，前端默认路径自动重连）。

## 3. 前端拼装

- **稳定出口** `frontend/src/private/`：`contract.ts`（契约类型 `PrivateClientModuleContract`）→ `stub.ts`（开源默认实现）→ `impl.ts`（默认 re-export stub）→ `index.ts`（主仓库调用点唯一 import 路径）。
- **挂载点** `frontend/src/private-impl/`（.gitignore）：`scripts/sync-private-modules.mjs` 在 dev/verify 启动时把 `../DaoHua-Private/frontend/antiMulti` 以 junction（Windows）/ symlink（POSIX）挂载于此。目录深度与原前端 `antiMulti` 子目录一致，私有实现内部相对 import 零改动。
  - **跨环境约束（易踩）**：挂载必须由「将来消费它的那套工具链」创建。Windows junction 在 WSL 内可正常解析，但 WSL（node 跑在 `/mnt/d`）创建的 symlink 指向 `/mnt/d/...` 这类 WSL 专属路径，Windows 侧完全无法解析——`vite.config.ts` 的 `existsSync` 判定私有模块缺失而回退开源 stub，握手不带 `moduleDeclaration`，完整版服务端随即以 4010 拒绝，前端只显示「该服务器要求使用专用客户端」。因此脚本以「能否解析到挂载入口 `index.ts`」为唯一判据：可解析即原样保留（不论谁创建），不可解析才重建。同一工作区同时用 Windows `dev.sh` 与 WSL `verify.sh` 时不会再互相破坏。
- **构建切换**：`vite.config.ts` 探测挂载点存在时经 `resolveId` 钩子仅将 `frontend/src/private/index.ts` 的 `./impl` 重定向到 `private-impl/index.ts`（避免误劫持其他目录 `./impl`）；构建混淆插件路径同步匹配 `/src/private-impl/`。tsc 始终按 stub 类型检查主仓库调用点；私有实现自带 tsconfig（`DaoHua-Private/frontend/tsconfig.json`）在完整口径 verify 中独立 `tsc --noEmit` 检查，并以契约对象赋值校验导出面。
- **留存边界**：主仓库保留通用注册保护、契约、默认实现和必要的连接错误提示。专用采集、判定、管理界面与测试随私有模块维护。
- **私有游戏资源 HD CDN 清单挂载（可选）**：主仓库 `frontend/src/private/cdnManifest.ts` → `cdnImpl.ts` 恒导出空清单 `{ version: 0, entries: {} }`；官方部署通过 `scripts/sync-cdn-assets.mjs` 将 HD 资源同步到独立 200 MB 图床相册并写入 `../DaoHua-Private/frontend/cdn/manifest.json`，由 `scripts/sync-private-modules.mjs`（本地/热更）与 `scripts/docker-build-prod.sh`（镜像构建）挂载至 `frontend/src/private-cdn/`（.gitignore），`vite.config.ts` 的 `privateCdnManifestRedirect` 仅在检测到该文件存在时注入真实映射。开源部署缺失该目录时打包产物零官方 CDN 外链，自动 100% 走本机同源静态资源；官方部署运行时仍具备单图失败自动回退同源与连续失败熔断兜底。

## 4. 构建与部署口径

`Server.Tests` 与 `Server.Clean` 使用同一个 `DaoHuaPrivateRoot`，完整版额外编入私有 `tests/Server.Tests/` 复用 PostgreSQL 夹具；独立测试仍在私有 `tests/DaoHuaPrivate.Tests/`。同一版本切换构建时，数据库中的策略按当前已装配模块读取。未装配模块不参与判定、不出现在运维响应中，保存通用策略时原样保留其配置。首次装配的扩展使用自身默认值；通用模块仍须完整且有效。

| 入口 | 口径 | 机制 |
| --- | --- | --- |
| `dotnet build` / `dev.sh` | 自动（探测） | MSBuild 默认探测兄弟目录 |
| `verify.sh` | 双口径 | 开源口径必跑不变；检测到私有仓库时追加私有后端测试与完整版前端构建/类型检查 |
| `docker compose -f compose.yaml` | 开源 | 构建上下文无私有内容，`DaoHuaPrivateRoot=/src/src/Private` 路径不存在自动跳过 |
| `docker-build-prod.sh` / `release-prod.sh` | 完整（强制） | staging 复制：主仓库源码 + `../DaoHua-Private/server` → `src/Private/server` 与 `frontend/src/private-impl` 真实目录，传 `REQUIRE_PRIVATE_MODULES=1`（`DaoHuaRequirePrivate=1` + `tsc` 门禁）；私有源码缺失即快速失败 |

生产镜像始终完整版；开源用户以主仓库自建永远得到开源版。`Dockerfile` 单一双口径：publish 传 `-p:DaoHuaPrivateRoot=/src/src/Private -p:DaoHuaRequirePrivate=${REQUIRE_PRIVATE_MODULES}`，开源场景按 0 自动跳过、生产场景按 1 强制校验。

## 5. 兼容矩阵与安全边界

| 组合 | 结果 |
| --- | --- |
| 开源后端 + 开源前端 | 正常连接 |
| 完整后端 + 开源前端 | 拒绝（4010，禁止自动重连） |
| 完整后端 + 完整前端 | 正常连接 |
| 完整前端 + 开源后端 | 优雅降级放行（开源后端忽略声明） |

模块声明只用于识别前后端拼装是否匹配，不是身份凭证。鉴权和准入由服务端执行。

## 6. 当前版本的公开边界

公开版本必须在无兄弟仓库时独立构建并保留通用注册保护；完整版本须配套验证准入、通知和管理功能。为避免公开专用判定，两种构建共享的只有通用能力与扩展契约，专项设计只在私有仓库维护。本次不改写 Git 历史，也不改变数据库结构或协议。
