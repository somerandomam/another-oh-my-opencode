import type { Plugin } from "@opencode/plugin"
import { z } from "zod"

/**
 * Optional builtin MCP servers (plugin option `builtinMcps: true`).
 *
 * OmO used to inject `websearch` (exa or tavily), `context7`, `grep_app` and `lsp` itself.
 * OpenCode 2 reads MCP servers from the host config (`mcp.servers`), which stays
 * authoritative: the builtin set is off by default, and when it is enabled a server the
 * host already defines (including a disabled one) is never replaced.
 *
 * Shape note: V1 `enabled: boolean` becomes the optional V2 `disabled` flag.
 */

// ---------------------------------------------------------------------------
// Types derived from the V2 plugin Context (no @opencode/schema runtime import)
// ---------------------------------------------------------------------------

type PluginContext = Parameters<Parameters<typeof Plugin.define>[0]["setup"]>[0]
type MCPEditor = Parameters<Parameters<PluginContext["mcp"]["transform"]>[0]>[0]

/** V2 `Mcp.ServerConfig` — the accepted shape of `editor.set(name, config)`. */
export type V2ServerConfig = Parameters<MCPEditor["set"]>[1]

// ---------------------------------------------------------------------------
// V1 config shapes (parity with src/mcp/*.ts)
// ---------------------------------------------------------------------------

export type V1RemoteMcpConfig = {
  readonly type: "remote"
  readonly url: string
  readonly enabled: boolean
  readonly headers?: Record<string, string>
  readonly oauth?: false
}

export type V1LocalMcpConfig = {
  readonly type: "local"
  readonly command: string[]
  readonly enabled: boolean
  readonly cwd?: string
  readonly environment?: Record<string, string>
}

export type V1McpConfig = V1RemoteMcpConfig | V1LocalMcpConfig

// ---------------------------------------------------------------------------
// Shape migration (V1 `enabled` → V2 `disabled`)
// ---------------------------------------------------------------------------

/**
 * Convert a V1 MCP config to the V2 `Mcp.ServerConfig` shape. The V1
 * `enabled: boolean` flag is inverted into the V2 optional `disabled` flag
 * (V2 omits `disabled` for an enabled server).
 */
export function toV2ServerConfig(v1: V1McpConfig): V2ServerConfig {
  if (v1.type === "local") {
    return {
      type: "local",
      command: [...v1.command],
      ...(v1.cwd !== undefined ? { cwd: v1.cwd } : {}),
      ...(v1.environment !== undefined ? { environment: { ...v1.environment } } : {}),
      ...(v1.enabled === false ? { disabled: true } : {}),
    }
  }

  return {
    type: "remote",
    url: v1.url,
    ...(v1.headers !== undefined ? { headers: { ...v1.headers } } : {}),
    ...(v1.oauth !== undefined ? { oauth: v1.oauth } : {}),
    ...(v1.enabled === false ? { disabled: true } : {}),
  }
}

// ---------------------------------------------------------------------------
// Builtin factories (parity with src/mcp/context7.ts, websearch.ts, grep-app.ts)
// ---------------------------------------------------------------------------

const CONTEXT7_URL = "https://mcp.context7.com/mcp"
const GREP_APP_URL = "https://mcp.grep.app"
const EXA_URL = "https://mcp.exa.ai/mcp?tools=web_search_exa"
const TAVILY_URL = "https://mcp.tavily.com/mcp/"

function normalizeContext7ApiKey(value: string | undefined): string | null {
  if (value === undefined || isPlaceholderContext7ApiKey(value)) return null
  return value.trim()
}

function isPlaceholderContext7ApiKey(value: string): boolean {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[<>"'`]/g, "")
    .replace(/[\s_-]+/g, " ")
  return normalized.length === 0 || normalized === "your api key"
}

export function createContext7Config(
  env: Record<string, string | undefined> = process.env,
): V1RemoteMcpConfig {
  const apiKey = normalizeContext7ApiKey(env.CONTEXT7_API_KEY)
  return {
    type: "remote",
    url: CONTEXT7_URL,
    enabled: true,
    ...(apiKey !== null ? { headers: { Authorization: `Bearer ${apiKey}` } } : {}),
    oauth: false,
  }
}

export function createGrepAppConfig(): V1RemoteMcpConfig {
  return { type: "remote", url: GREP_APP_URL, enabled: true, oauth: false }
}

export function createWebsearchConfig(
  env: Record<string, string | undefined> = process.env,
  provider: "exa" | "tavily" = "exa",
): V1RemoteMcpConfig | undefined {
  if (provider === "tavily") {
    const tavilyKey = env.TAVILY_API_KEY
    if (!tavilyKey) return undefined
    return {
      type: "remote",
      url: TAVILY_URL,
      enabled: true,
      headers: { Authorization: `Bearer ${tavilyKey}` },
      oauth: false,
    }
  }

  return {
    type: "remote",
    url: EXA_URL,
    enabled: true,
    ...(env.EXA_API_KEY ? { headers: { Authorization: `Bearer ${env.EXA_API_KEY}` } } : {}),
    oauth: false,
  }
}

/**
 * The lsp server exists only when `OMO_LSP_DAEMON_CLI` names the daemon CLI. Without it
 * nothing is registered: a placeholder would only add a dead entry to the host's list.
 */
export function createLspServerConfig(
  env: Record<string, string | undefined> = process.env,
): V1LocalMcpConfig | undefined {
  const daemonCli = env.OMO_LSP_DAEMON_CLI
  if (typeof daemonCli !== "string" || daemonCli.length === 0) return undefined
  return {
    type: "local",
    command: [daemonCli, "mcp"],
    enabled: true,
    ...(env.LSP_TOOLS_MCP_CWD !== undefined ? { cwd: env.LSP_TOOLS_MCP_CWD } : {}),
  }
}

// ---------------------------------------------------------------------------
// Builtin factory (parity with src/mcp/index.ts createBuiltinMcps)
// ---------------------------------------------------------------------------

export type BuiltinMcpOptions = {
  readonly disabledMcps?: readonly string[]
  readonly env?: Record<string, string | undefined>
  readonly websearchProvider?: "exa" | "tavily"
}

export function createBuiltinMcps(options: BuiltinMcpOptions = {}): Record<string, V1McpConfig> {
  const disabled = new Set(options.disabledMcps ?? [])
  const env = options.env ?? process.env
  const mcps: Record<string, V1McpConfig> = {}

  if (!disabled.has("websearch")) {
    const websearch = createWebsearchConfig(env, options.websearchProvider ?? "exa")
    if (websearch) mcps.websearch = websearch
  }
  if (!disabled.has("context7")) {
    mcps.context7 = createContext7Config(env)
  }
  if (!disabled.has("grep_app")) {
    mcps.grep_app = createGrepAppConfig()
  }
  if (!disabled.has("lsp")) {
    const lsp = createLspServerConfig(env)
    if (lsp) mcps.lsp = lsp
  }

  return mcps
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

const omoMcpRpc = {
  id: "omo.mcp",
  methods: {
    list: {
      input: z.object({}),
      output: z.object({
        servers: z.array(
          z.object({ name: z.string(), status: z.string(), error: z.string().optional() }),
        ),
      }),
    },
  },
  events: {},
}

export async function registerMcp(
  ctx: PluginContext,
  options: BuiltinMcpOptions = {},
): Promise<() => Promise<void>> {
  // Existing host configuration is authoritative, including intentionally disabled servers.
  const servers = ctx.options.builtinMcps === true ? createBuiltinMcps(options) : {}
  const registrations: { dispose(): Promise<void> }[] = []
  const cleanup = async () => {
    for (const handle of registrations.splice(0).reverse()) await handle.dispose()
  }
  try {
    for (const [name, v1] of Object.entries(servers)) {
      const v2 = toV2ServerConfig(v1)
      registrations.push(
        await ctx.mcp.transform(editor => {
          if (editor.get(name) === undefined) editor.set(name, v2)
        }),
      )
    }
    // Diagnostic RPC (id "omo.mcp"): the live `ctx.mcp.list()`, to check which servers a session sees.
    registrations.push(
      await ctx.rpc.register(omoMcpRpc, {
        list: async () => {
          const location = ctx.location?.directory
            ? { location: { directory: ctx.location.directory } }
            : undefined
          const result = await ctx.mcp.list(location)
          return {
            servers: result.data.map(server => ({
              name: server.name,
              status: server.status.status,
              ...("error" in server.status ? { error: server.status.error } : {}),
            })),
          }
        },
      }),
    )
    return cleanup
  } catch (error) {
    await cleanup()
    throw error
  }
}
