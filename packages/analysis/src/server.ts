import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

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

import {
  AnalysisResult,
  type AnalysisInput,
  type KnowledgeFinding,
  type LearningAnalyzer,
  type LearningLookup,
} from "./contract";
import { ANALYSIS_PROMPT } from "./prompt";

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
  systemPrompt?: string;
  model?: string;
  output: z.ZodType<T>;
  // oxlint-disable-next-line typescript/no-explicit-any -- the SDK's own tool list type
  tools: SdkMcpToolDefinition<any>[];
  apiKey: string | null;
  configDir: string;
  claudePath?: string;
  onMessage?: (message: SDKMessage) => void;
};

export async function runAgent<T>(
  {
    prompt,
    systemPrompt,
    model,
    output,
    tools,
    apiKey,
    configDir,
    claudePath,
    onMessage,
  }: AgentRequest<T>,
  query: (params: Parameters<typeof sdkQuery>[0]) => AsyncIterable<SDKMessage> = sdkQuery,
): Promise<T> {
  // Without a key the CLI could fall back to another login, which third-party apps may not use.
  if (!apiKey) throw new AgentError("missing_api_key", "No Anthropic API key is stored");
  const messages = query({
    prompt,
    options: {
      systemPrompt,
      model,
      tools: [],
      mcpServers: { kotoha: createSdkMcpServer({ name: "kotoha", alwaysLoad: true, tools }) },
      allowedTools: tools.map((t) => `mcp__kotoha__${t.name}`),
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

export const anthropicApiKey = { service: "dev.kotoha.app", name: "anthropic-api-key" };

export class ClaudeAnalyzer implements LearningAnalyzer {
  constructor(
    private readonly setup: {
      secrets: Pick<typeof Bun.secrets, "get">;
      configDir: string;
      claudePath?: string;
      model?: string;
      onMessage?: (message: SDKMessage) => void;
    },
    private readonly query?: (params: Parameters<typeof sdkQuery>[0]) => AsyncIterable<SDKMessage>,
  ) {
    // Claude writes session files holding the input even with persistSession off, so nothing it
    // leaves outlives a run; a crash may have left some behind before this process started.
    rmSync(setup.configDir, { recursive: true, force: true });
  }

  async analyze(input: AnalysisInput, lookup: LearningLookup): Promise<AnalysisResult> {
    const { secrets, ...setup } = this.setup;
    let lookupFailed = false;
    mkdirSync(setup.configDir, { recursive: true });
    const configDir = mkdtempSync(join(setup.configDir, "run-"));
    const result = await runAgent(
      {
        ...setup,
        configDir,
        apiKey: await secrets.get(anthropicApiKey),
        systemPrompt: ANALYSIS_PROMPT,
        prompt: JSON.stringify(input),
        output: AnalysisResult,
        tools: lookupTools(lookup, () => (lookupFailed = true)),
      },
      this.query,
    ).finally(() => rmSync(configDir, { recursive: true, force: true }));
    if (!lookupFailed) return result;
    // Without a working lookup the Host can't rule out that a "new" item already exists.
    const isNew = (f: KnowledgeFinding) => f.existingItemId === undefined;
    return {
      ...result,
      knowledge: result.knowledge.filter((f) => !isNew(f)),
      held: [
        ...(result.held ?? []),
        ...result.knowledge
          .filter(isNew)
          .map((f) => ({ excerpt: f.headword, reason: "lookup_failed", sources: f.sources })),
      ],
    };
  }
}

const readOnly = { annotations: { readOnlyHint: true } };
// Keeps each lookup's answer small enough that past learning never crowds out today's input.
const limit = { candidates: 10, history: 20, sessions: 10 };

function lookupTools(lookup: LearningLookup, onFailure: () => void) {
  const answer = (read: () => unknown) => {
    try {
      return { content: [{ type: "text" as const, text: JSON.stringify(read()) }] };
    } catch {
      onFailure();
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: "Lookup failed, so it is unknown whether past learning matches. Put the candidate in held with reason lookup_failed.",
          },
        ],
      };
    }
  };
  return [
    tool(
      "searchKnowledge",
      "Find existing Knowledge Items whose headword or meaning contains the query, with their usage IDs.",
      { query: z.string().trim().min(1).max(200) },
      async ({ query }) =>
        answer(() =>
          lookup
            .searchKnowledge(query)
            .slice(0, limit.candidates)
            .map(({ id, kind, headword, meaning, usages }) => ({
              id,
              kind,
              headword,
              meaning,
              usages,
            })),
        ),
      readOnly,
    ),
    tool(
      "getKnowledge",
      "Get one Knowledge Item with its examples and the learner's corrections.",
      { id: z.string().max(200) },
      async ({ id }) =>
        answer(() => {
          const item = lookup.getKnowledge(id);
          if (!item) return null;
          const { kind, headword, meaning, examples, corrections, usages } = item;
          return { id, kind, headword, meaning, examples, corrections, usages };
        }),
      readOnly,
    ),
    tool(
      "getLearningHistory",
      "Get when and with what help the learner used a usage.",
      { usageId: z.string().max(200) },
      async ({ usageId }) =>
        answer(() => lookup.getLearningHistory(usageId).slice(0, limit.history)),
      readOnly,
    ),
    tool(
      "getRecentMistakes",
      "Get the learner's recent unresolved mistakes.",
      {},
      async () => answer(() => lookup.getRecentMistakes().slice(0, limit.history)),
      readOnly,
    ),
    tool(
      "getPreviousSessions",
      "Get recent earlier study days with short excerpts of their notes.",
      {},
      async () => answer(() => lookup.getPreviousSessions().slice(0, limit.sessions)),
      readOnly,
    ),
  ];
}
