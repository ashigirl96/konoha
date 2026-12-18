import { expect, test } from "bun:test";

import { Outbox } from "./browser";

test("the WebView keeps events until the Host acknowledges them, retrying after a failure", async () => {
  const sent: string[][] = [];
  let failNext = true;
  const outbox = new Outbox<string>(
    async (batch) => {
      sent.push(batch);
      await Promise.resolve();
      if (failNext) {
        failNext = false;
        throw new Error("Host busy");
      }
    },
    () => {},
    0,
  );

  outbox.push("e1");
  outbox.push("e2");
  expect(outbox.unsaved).toBe(2);
  await outbox.drain();

  expect(outbox.unsaved).toBe(0);
  expect(sent).toEqual([["e1"], ["e1", "e2"]]);
});
