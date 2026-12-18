import {
  createSdkMcpServer,
  query as sdkQuery,
  tool,
  type SDKAssistantMessageError,
  type SDKMessage,
  type SdkMcpToolDefinition,
  type SDKResultError,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

export type AgentFailure = "missing_api_key" | SDKAssistantMessageError | SDKResultError["subtype"];

export class AgentError extends Error {
  constructor(
    readonly reason: AgentFailure,
    message: string,
  ) {
    super(message);
  }
}

export type AgentRequest<T> = {
  prompt: string;
  output: z.ZodType<T>;
  // oxlint-disable-next-line typescript/no-explicit-any -- the SDK's own tool list type
  tools: SdkMcpToolDefinition<any>[];
  apiKey: string | null;
  configDir: string;
  claudePath?: string;
  onMessage?: (message: SDKMessage) => void;
};

export async function runAgent<T>(
  { prompt, output, tools, apiKey, configDir, claudePath, onMessage }: AgentRequest<T>,
  query: (params: Parameters<typeof sdkQuery>[0]) => AsyncIterable<SDKMessage> = sdkQuery,
): Promise<T> {
  // Without a key the CLI could fall back to another login, which third-party apps may not use.
  if (!apiKey) throw new AgentError("missing_api_key", "No Anthropic API key is stored");
  const messages = query({
    prompt,
    options: {
      tools: [],
      mcpServers: { kotoha: createSdkMcpServer({ name: "kotoha", alwaysLoad: true, tools }) },
      allowedTools: ["mcp__kotoha__*"],
      permissionMode: "dontAsk",
      settingSources: [],
      persistSession: false,
      outputFormat: { type: "json_schema", schema: z.toJSONSchema(output, { target: "draft-7" }) },
      pathToClaudeCodeExecutable: claudePath,
      env: { ANTHROPIC_API_KEY: apiKey, CLAUDE_CONFIG_DIR: configDir },
    },
  });
  let apiError: SDKAssistantMessageError | undefined;
  for await (const message of messages) {
    onMessage?.(message);
    if (message.type === "assistant" && message.error) apiError = message.error;
    if (message.type !== "result") continue;
    if (message.subtype !== "success")
      throw new AgentError(message.subtype, message.errors.join("\n"));
    if (message.is_error) throw new AgentError(apiError ?? "unknown", message.result);
    return output.parse(message.structured_output);
  }
  throw new AgentError("unknown", "Claude ended without a result");
}

// Packaging check: the answer is only knowable by calling the in-process tool.
export function probeAgent(
  setup: Pick<AgentRequest<unknown>, "apiKey" | "configDir" | "claudePath">,
  log: (...data: unknown[]) => void = console.log,
) {
  return runAgent({
    ...setup,
    prompt: "Call get_word and answer with the word it returns.",
    output: z.object({ word: z.string() }),
    tools: [
      tool("get_word", "Returns today's word", {}, async () => ({
        content: [{ type: "text", text: "kotoha-4" }],
      })),
    ],
    onMessage: (m) => {
      if (m.type === "system" && m.subtype === "init") log("[agent-probe] tools", m.tools);
    },
  });
}
