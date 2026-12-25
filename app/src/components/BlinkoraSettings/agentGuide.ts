import { getBlinkoraEndpoint } from '@/lib/blinkoraEndpoint'
import type { ApiAgentToken } from '@/lib/trpcContract'

export function buildWorkspaceTokenGuide(token: ApiAgentToken) {
  const baseUrl = getBlinkoraEndpoint('/').replace(/\/$/, '')
  const writable = token.grants.some(g => g.access === 'write')
  const skillMdUrl = `${baseUrl}/api/agent/blinkora-workspace/SKILL.md`
  const skillZipUrl = `${baseUrl}/api/agent/blinkora-workspace.zip`
  const mcpGuideUrl = `${baseUrl}/api/agent/mcp-guide.md`
  return `请使用 Blinkora Workspace Skill / MCP 访问我的 Blinkora。

当前令牌：${token.name}
授权工作区：
${token.grants.map(g => `- ${g.workspaceName} (workspaceId=${g.workspaceId}) · ${g.access === 'write' ? '读写' : '只读'}`).join('\n') || '暂无授权，请勿读写数据。'}

环境变量：
BLINKORA_BASE_URL=${baseUrl}
BLINKORA_AGENT_TOKEN=${token.token || '<请先刷新令牌>'}

MCP：
- SSE endpoint: ${baseUrl}/sse
- 请求头：Authorization: Bearer \${BLINKORA_AGENT_TOKEN}
- 先调用 getWorkspaceContext 获取 workspaces，按 id 选择目标。
- 每次业务调用在 arguments 中传一个 workspaceId。只有一个授权时可省略。
- 读取附件请携带 X-Workspace-Id 请求头和同一令牌。

Skill / 文档资源：
- 在线 MCP 指南：${mcpGuideUrl}
- Skill Markdown：${skillMdUrl}
- Skill zip：${skillZipUrl}

给支持本地 skill 的 Agent 安装：
\`\`\`bash
mkdir -p .agents/skills/blinkora-workspace
curl -fsSL \\
  -H "Authorization: Bearer \${BLINKORA_AGENT_TOKEN}" \\
  "\${BLINKORA_BASE_URL}/api/agent/blinkora-workspace/SKILL.md" \\
  -o .agents/skills/blinkora-workspace/SKILL.md
\`\`\`

下载 zip：
\`\`\`bash
curl -fsSL \\
  -H "Authorization: Bearer \${BLINKORA_AGENT_TOKEN}" \\
  "\${BLINKORA_BASE_URL}/api/agent/blinkora-workspace.zip" \\
  -o blinkora-workspace.zip
\`\`\`

权限边界：
- 仅可访问上面列出的工作区。每次只操作一个工作区，权限变更后重新查询上下文。
- 只读区不可写入笔记、评论或引用，也不能清理标签。
- 不允许上传、删除、移动或重命名附件、跨区移动笔记、彻底删除笔记、备份或修改配置。

推荐 MCP 工具：
getWorkspaceContext${token.grants.length ? '、searchBlinkora、getBlinkora、listReferences、listComments、listTagTree、listOperationLogs' : ''}
${writable ? '仅限读写区：upsertBlinkora、updateBlinkora、deleteBlinkora、addReference、removeReference、setReferences、createComment、updateComment、cleanupOrphanTags' : '没有写入权限。'}

${writable ? `写入提醒：
- 搜索是普通关键词 / metadata 检索，不是语义、向量、embedding 或 RAG 搜索。
- tags 是只读派生结果，不是独立可写字段；新增、移除或重命名卡片标签时，先读原笔记，修改 content 里的 hashtag，再调用 updateBlinkora，Blinkora 会自动同步标签树。
- 正文 hashtag 清理后仍留在 listTagTree 的 0 引用历史孤标签，先用 cleanupOrphanTags({ dryRun: true }) 预览，再对确认的孤标签 id 或 all: true 执行清理；不要用它维护卡片标签。
- metadata.properties 是自定义属性；修改 metadata 前先读原笔记并合并，避免覆盖导入键、来源、哈希等维护字段。
- updateBlinkora 不传 content、type 或状态字段时保持原值。
` : ''}- listOperationLogs 可按 afterId 增量读取用户和 Agent 的笔记操作日志。
- 读取附件文件时继续携带 Authorization: Bearer \${BLINKORA_AGENT_TOKEN}。
- 不能通过工作区令牌上传、删除、移动或重命名附件文件，不能彻底删除笔记或跨 Workspace 移动卡片。

注意：
不要将令牌写入仓库、Skill、脚本、提交记录或公开日志。`
}
