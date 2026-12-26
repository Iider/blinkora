# 工作区令牌、MCP 和 Skill 接入

## 设置页怎么用

进入「设置 → Agent访问」或 `/settings?section=agent`。选择或新建令牌。勾选工作区默认只读，改成读写后可修改该区数据。取消勾选立即撤权。新令牌和新工作区默认无授权，顶栏工作区不影响授权。

- 查看权限时，先选中令牌。已勾选的工作区就是它能访问的范围，右侧显示「只读」或「读写」。下方调用指南会同步更新。
- 每个令牌可单独重命名、刷新、撤销。刷新保留授权，使旧密钥失效。删除工作区只移除相关授权。
- 复制调用指南会包含明文令牌，只给可信的 Agent。旧令牌没有明文时需要刷新。
- 账号使用 `agentTokens.list/create/update/rotate/revoke`。update 传 `{id,name}` 或 `{id,workspaceId,access}`，access 支持 read、write、none。旧客户端创建时显式给出 workspaceId 仍授予单区读写。
- SQLite v3 自动迁移旧授权并保留原权限上限。升级前备份，旧程序不能直接打开 v3 库。

## Token 存储和安全边界

- token 格式：`bkws_...`。
- 数据库保存 `tokenHash` 用于认证，也保存 `token` 明文用于设置页回显。
- 数据库备份要按敏感数据处理。
- 不要把 token 写进仓库、脚本、提交记录、公开日志或 Skill 文件。
- 每次只能访问一个已授权工作区。
- 读写区允许：闪念、笔记、待办、评论、笔记引用和 metadata 自定义属性读写；标签树可读，可受限清理无卡片引用且没有子标签的孤标签；同 Workspace 附件文件可读取。
- 禁止：未授权 Workspace、附件写入和管理、备份、配置、工作区管理和 admin 类接口。

## MCP 使用

把设置页指南里的变量交给 Agent：

```bash
export BLINKORA_BASE_URL="http://localhost:6676"
export BLINKORA_AGENT_TOKEN="bkws_xxx"
```

MCP 入口：

```text
${BLINKORA_BASE_URL}/sse
```

认证头：

```text
Authorization: Bearer ${BLINKORA_AGENT_TOKEN}
```

- 先调用 `getWorkspaceContext`，不传参数。`workspaces` 列出授权的 `id`、`name` 和 `access`。空数组表示没有数据权限。
- 每次业务调用在 `arguments` 传一个整数 `workspaceId`，只有一个授权时可省略。例如已授权 7 时可用 `{"workspaceId":7,"searchText":"项目"}`。多区分次查询，日志游标按工作区保存。
- `read` 只允许读取，`write` 允许读写。只在指定的读写区修改内容。附件和 tRPC 请求使用 `X-Workspace-Id` 请求头。权限变化后重新获取上下文。

可用 MCP 工具：

- `getWorkspaceContext`
- `searchBlinkora`
- `getBlinkora`
- `upsertBlinkora`
- `updateBlinkora`
- `deleteBlinkora`
- `listReferences`
- `addReference`
- `removeReference`
- `setReferences`
- `listComments`
- `createComment`
- `updateComment`
- `listTagTree`
- `cleanupOrphanTags`
- `listOperationLogs`

Agent 批量导入或维护时建议：

- 先调用 `getWorkspaceContext` 确认目标工作区授权。
- `searchBlinkora` 是普通关键词和 metadata 检索，不提供语义、向量、embedding 或 RAG 搜索。
- 常用筛选：`searchText`、`type`、`isArchived`、`isRecycle`、`tagId`、`withoutTag`、`withFile`、`withLink`、`hasTodo`、`startDate`、`endDate`、`metadata` / `metadataContains`。
- `isArchived` 默认只查未归档；传 `true` 查归档，传 `null` 同时查普通和归档。`isRecycle: true` 查回收站。
- `isReviewed` 表示每日回顾状态，不表示审核、审批或内容审计。
- 用 `metadata.importSourceKey`、`metadata.sha256` 或其他稳定 workflow key 做幂等导入。
- 用 `searchBlinkora` 的 `metadata` / `metadataContains` 做 JSON 子集匹配，避免靠全文搜索猜记录。
- `metadata.properties` 是给人看的自定义属性，只放扁平值：字符串、数字、布尔、`null` 或字符串数组。
- 修改 `metadata.properties` 前先读原笔记并合并完整 `metadata`；`updateBlinkora` 传入 `metadata` 时会替换整个 metadata 对象，不要丢掉导入键、来源、哈希等维护字段。
- `updateBlinkora` 未传 `content`、`type`、`isArchived`、`isRecycle`、`isTop`、`isReviewed` 时保持原值。
- 先创建全部笔记，再用 `setReferences` 第二轮写入笔记间引用。
- 通过正文写 `#父/子` 形式的标签，不直接写标签树。
- 历史孤标签先用 `cleanupOrphanTags({ "dryRun": true })` 预览，再指定 tag id 或传 `all: true`，并设置 `dryRun: false` 执行清理；不要用它维护卡片标签。
- 维护卡片前需要追踪用户改动时，用 `listOperationLogs` 读取系统级操作日志，不依赖“操作日志”卡片作为事实来源。
- 推荐增量查询：`listOperationLogs({ "afterId": 上次处理到的日志 id, "actorType": "user", "noteTypes": [1], "orderBy": "asc" })`。
- 工作区令牌可以读取笔记返回的 `/api/file/...` 或 `/api/s3file/...` 附件路径；读取时继续携带 `Authorization: Bearer ${BLINKORA_AGENT_TOKEN}`。
- 工作区令牌不能上传、删除、移动或重命名附件文件，不能彻底删除笔记，也不能跨 Workspace 移动卡片。
- 具体工作区的内容保留策略、标签语义、metadata 字段语义、卡片或 wiki 写法，放到该工作区或项目的 `AGENTS.md`。

常见写法：

自定义属性写到 `metadata.properties`。先读原笔记，再把原有 `metadata` 合并回去：

```json
{
  "id": 123,
  "metadata": {
    "importSourceKey": "保留原有维护字段",
    "properties": {
      "status": "open",
      "rating": 4,
      "tags": ["AI", "workflow"]
    }
  }
}
```

卡片关联用笔记 id 写有向引用。完整替换某张卡片的出链时调用 `setReferences`：

```json
{
  "fromNoteId": 123,
  "toNoteIds": [456, 789]
}
```

只增删一条引用时，用 `addReference` 或 `removeReference`，不要为了单条修改误用 `setReferences` 覆盖整组出链。
`removeReference` 可以清理涉及回收站笔记的既有引用；已知引用 `id` 时优先传 `id`，没有 `id` 时再传 `fromNoteId` / `toNoteId`。

## 从卡片发起讨论

单卡菜单里的“与 Agent 讨论”用于把当前卡片交给外部 Agent，和卡片上的“复制”用途不同：

- “复制”复制卡片正文，适合直接粘贴内容。
- “与 Agent 讨论”复制卡片 id、标题、Workspace 和链接，不复制整篇正文。
- Agent 收到后应使用卡片 id 调用 `getBlinkora` 读取最新内容，不能把复制出来的标题或链接当作事实源。
- 讨论默认只读；只有用户明确要求“写回”后，Agent 才能重新读取卡片并提交修改。

交接文本不包含正文，粘贴进已有会话时不会重复占用长卡片的对话上下文。

## Skill 和文档资源

这些只读资源用于让 AI 安装或加载 Blinkora Workspace Skill。任意有效工作区令牌都可以访问这些资源，但业务数据仍按工作区隔离。

- 在线指南：`${BLINKORA_BASE_URL}/api/agent/mcp-guide.md`
- Skill Markdown：`${BLINKORA_BASE_URL}/api/agent/blinkora-workspace/SKILL.md`
- Skill zip：`${BLINKORA_BASE_URL}/api/agent/blinkora-workspace.zip`

安装完整 Skill 包到项目级 `.agents`：

```bash
mkdir -p .agents/skills
curl -fsSL \
  -H "Authorization: Bearer ${BLINKORA_AGENT_TOKEN}" \
  "${BLINKORA_BASE_URL}/api/agent/blinkora-workspace.zip" \
  -o /tmp/blinkora-workspace.zip
unzip -oq /tmp/blinkora-workspace.zip -d .agents/skills
```

完整包包含 `SKILL.md`、`references/mcp-guide.md` 和
`references/mcp-sse-python-client.md`。只需要读取主 Skill 时，可以直接请求：

```bash
curl -fsSL \
  -H "Authorization: Bearer ${BLINKORA_AGENT_TOKEN}" \
  "${BLINKORA_BASE_URL}/api/agent/blinkora-workspace/SKILL.md"
```

只读查看在线指南：

```bash
curl -fsSL \
  -H "Authorization: Bearer ${BLINKORA_AGENT_TOKEN}" \
  "${BLINKORA_BASE_URL}/api/agent/mcp-guide.md"
```

## Skill 唯一来源与同步

`.agents/skills/blinkora-workspace/` 是 Blinkora Workspace Skill 的唯一可编辑来源。
服务端在线指南、单文件 Skill 和下载 zip 都在 Rust 编译时直接读取这份目录，不能再各自维护一份手写副本。

本机的这些目录都是分发目标，不是新的来源：

- `~/.hermes/skills/blinkora-workspace/`
- `~/.agents/skills/blinkora-workspace/`
- `~/.codex/skills/blinkora-workspace/`
- `/Volumes/SSD/skills/blinkora-workspace/`

改动流程：

1. 先修改仓库里的唯一来源，并运行对应测试。
2. 先预览同步差异：`bun run skill:sync -- --check`。
3. 确认后执行：`bun run skill:sync -- --apply`。
4. 运行 `hermes gateway restart`；正在进行的 Hermes 会话再执行 `/reset`，让它重新加载 Skill。

如果 Hermes 日常使用中出现值得保留的局部改动，先把它人工合并回仓库来源，验证后再向外同步；不要把运行时目录或 SSD 备份目录直接当作反向覆盖源。

## 烟测重点

每次改工作区令牌、MCP 或 Skill 资源后，至少确认这些项：

- 自动专项 smoke：

```bash
BLINKORA_BASE_URL=http://127.0.0.1:6676 \
BLINKORA_ACCOUNT_TOKEN=<account_jwt> \
bun run smoke:agent
```

- 未鉴权访问 `/api/agent/*` 返回 `401`。
- 创建工作区令牌后，`agentTokens.list` 能回显 token，且不返回 `tokenHash`。
- 刷新所选令牌后，旧 token 失效，新 token 可用。
- 用 Workspace A token 调用 `getWorkspaceContext` 返回 Workspace A。
- 用 Workspace A token 搜索不到 Workspace B 内容。
- 用 Workspace A token 携带 Workspace B 的 `x-workspace-id` 返回 `401`。
- 用工作区令牌调用 `workspaces.list` / `config.list` 返回 `403`。
- 用工作区令牌能读取授权 Workspace 的附件文件，但不能调用 `/api/file/upload`、`/api/file/delete` 或 `attachments.*` 管理接口。
- 用工作区令牌连接 MCP 后，工具列表只包含 workspace context、note、reference、comment、tag tree、operation log 相关工具。
- `getWorkspaceContext`、`searchBlinkora`、`getBlinkora`、`upsertBlinkora`、`updateBlinkora`、`listReferences`、`addReference`、`removeReference`、`setReferences`、`listComments`、`createComment`、`updateComment`、`listTagTree`、`cleanupOrphanTags`、`listOperationLogs` 主路径可用。
- `listOperationLogs` 支持 `afterId`、`actorType`、`noteTypes`、`actions`、`changedField` 等筛选，默认操作日志设置只记录笔记类型 `1`。
- `/api/agent/mcp-guide.md`、`/api/agent/blinkora-workspace/SKILL.md`、`/api/agent/blinkora-workspace.zip` 能被任意有效工作区令牌读取或下载；zip 同时包含主 Skill 和两个 reference 文件。
