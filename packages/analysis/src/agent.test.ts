import { expect, test } from "bun:test";

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

import { AgentError, runAgent } from "./server";

const Answer = z.object({ said: z.string() });

function replay(...messages: object[]) {
  return () =>
    (async function* () {
      yield* messages as SDKMessage[];
    })();
}

const request = {
  prompt: "say hi",
  output: Answer,
  tools: [],
  apiKey: "sk-test",
  configDir: "/tmp/x",
};

test("returns the structured output of a successful run", async () => {
  const query = replay({
    type: "result",
    subtype: "success",
    is_error: false,
    structured_output: { said: "hi" },
  });

  expect(await runAgent(request, query)).toEqual({ said: "hi" });
});

test("an invalid API key fails with a typed authentication error", async () => {
  // Shapes recorded from claude 2.1.352 run with an invalid key.
  const query = replay(
    { type: "system", subtype: "init", tools: ["StructuredOutput"] },
    {
      type: "assistant",
      error: "authentication_failed",
      message: { content: [{ type: "text", text: "Invalid API key · Fix external API key" }] },
    },
    {
      type: "result",
      subtype: "success",
      is_error: true,
      api_error_status: 401,
      result: "Invalid API key · Fix external API key",
    },
  );

  const failure = await runAgent(request, query).catch((e: unknown) => e);

  expect(failure).toBeInstanceOf(AgentError);
  expect(failure).toMatchObject({ reason: "authentication_failed" });
});

test("without an API key it fails before starting Claude", async () => {
  let started = false;
  const query = () => {
    started = true;
    return replay()();
  };

  const failure = await runAgent({ ...request, apiKey: null }, query).catch((e: unknown) => e);

  expect(failure).toMatchObject({ reason: "missing_api_key" });
  expect(started).toBe(false);
});

test("a run that never produces valid structured output fails with the SDK's reason", async () => {
  const query = replay({
    type: "result",
    subtype: "error_max_structured_output_retries",
    is_error: true,
    errors: ["output did not match the schema"],
  });

  const failure = await runAgent(request, query).catch((e: unknown) => e);

  expect(failure).toMatchObject({
    reason: "error_max_structured_output_retries",
    message: "output did not match the schema",
  });
});
