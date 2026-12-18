import { expect, test } from "bun:test";

import { assembleTranscript } from "./transcript-assembler";

let seq = 0;
const said = (who: "me" | "gpt", delta: string, start_ms: number, end_ms: number) => ({
  type: who === "me" ? "session.input_transcript.delta" : "session.output_transcript.delta",
  event_id: `evt_${++seq}`,
  delta,
  start_ms,
  end_ms,
});

test("deltas of one speaker form one utterance until a long pause", () => {
  const { utterances } = assembleTranscript("c1", [
    said("me", "I went", 0, 400),
    said("me", " hiking", 450, 900),
    said("me", " Mt. Takao.", 3000, 3800),
  ]);

  expect(utterances.map((u) => [u.speaker, u.text, u.startMs, u.endMs])).toEqual([
    ["learner", "I went hiking", 0, 900],
    ["learner", "Mt. Takao.", 3000, 3800],
  ]);
});

test("a quick reply from the other side ends the turn, an overlapping back-channel does not", () => {
  const { utterances } = assembleTranscript("c1", [
    said("gpt", "So what did you", 0, 600),
    said("me", " uh-huh", 300, 500),
    said("gpt", " do on Sunday?", 650, 1200),
    said("me", "I stayed", 1500, 1900),
    said("gpt", " Oh?", 2000, 2200),
    said("me", " at home.", 2300, 2800),
  ]);

  expect(utterances.map((u) => [u.speaker, u.text])).toEqual([
    ["partner", "So what did you do on Sunday?"],
    ["learner", "uh-huh"],
    ["learner", "I stayed"],
    ["partner", "Oh?"],
    ["learner", "at home."],
  ]);
});

test("deltas arriving out of order are placed by their start time", () => {
  const late = said("me", " a dog.", 500, 900);
  const { utterances } = assembleTranscript("c1", [said("me", "I have", 0, 400), late]);
  const reordered = assembleTranscript("c1", [late, said("me", "I have", 0, 400)]);

  expect(reordered.utterances.map((u) => u.text)).toEqual(utterances.map((u) => u.text));
  expect(utterances.map((u) => u.text)).toEqual(["I have a dog."]);
});

const close = { type: "session.close" };
const closed = { type: "session.closed", event_id: "evt_closed", reason: "close_requested" };
const ended = { type: "connection.ended" };

test("deltas that arrive after session.close are kept, and session.closed confirms nothing is missing", () => {
  const { utterances, gapPossible } = assembleTranscript("c1", [
    said("me", "Bye for now.", 0, 700),
    close,
    said("gpt", "Bye!", 900, 1200),
    closed,
    ended,
  ]);

  expect(utterances.map((u) => [u.speaker, u.text, u.possiblyIncomplete])).toEqual([
    ["learner", "Bye for now.", false],
    ["partner", "Bye!", false],
  ]);
  expect(gapPossible).toBe(false);
});

test("a connection that ends without session.closed may have lost the end of each speaker's last utterance", () => {
  const { utterances, gapPossible } = assembleTranscript("c1", [
    said("gpt", "How was", 0, 400),
    said("gpt", " your weekend?", 450, 900),
    said("me", "It was", 1200, 1500),
    said("gpt", "Nice.", 1800, 2000),
    said("me", " great, I", 1600, 2100),
    close,
    ended,
  ]);

  expect(utterances.map((u) => [u.text, u.possiblyIncomplete])).toEqual([
    ["How was your weekend?", false],
    ["It was great, I", true],
    ["Nice.", true],
  ]);
  expect(gapPossible).toBe(true);
});

test("a dropped call is a possible gap too, while a call still in progress is not", () => {
  const events = [said("me", "I think", 0, 400)];

  expect(assembleTranscript("c1", events).gapPossible).toBe(false);
  expect(assembleTranscript("c1", [...events, ended]).gapPossible).toBe(true);
});
