import type { TranscriptDelta, Utterance } from "./contract";

// shortcut: the pause that ends an utterance is a guess; tune it with real transcripts from #3.
const pauseMs = 1000;

export function assembleTranscript(connectionId: string, events: readonly { type: string }[]) {
  const deltas = events.filter(isDelta).toSorted((a, b) => a.start_ms - b.start_ms);
  const utterances: Utterance[] = [];
  const open = new Map<Utterance["speaker"], Utterance>();
  const lastStart = new Map<Utterance["speaker"], number>();
  for (const d of deltas) {
    const speaker = d.type === "session.input_transcript.delta" ? "learner" : "partner";
    const other = speaker === "learner" ? "partner" : "learner";
    const last = open.get(speaker);
    // The other side starting after this speaker fell silent took the turn; overlapping speech is a back-channel.
    const turnTaken = last !== undefined && (lastStart.get(other) ?? -Infinity) > last.endMs;
    lastStart.set(speaker, d.start_ms);
    if (last && !turnTaken && d.start_ms - last.endMs <= pauseMs) {
      last.text += d.delta;
      last.endMs = Math.max(last.endMs, d.end_ms);
      last.fragmentEventIds.push(d.event_id);
    } else {
      const next: Utterance = {
        id: `${connectionId}/${d.event_id}`,
        connectionId,
        speaker,
        startMs: d.start_ms,
        endMs: d.end_ms,
        text: d.delta,
        fragmentEventIds: [d.event_id],
        possiblyIncomplete: false,
      };
      utterances.push(next);
      open.set(speaker, next);
    }
  }
  const has = (type: string) => events.some((e) => e.type === type);
  // Without session.closed the server never confirmed it flushed; the data channel is ordered, so only tails can be cut.
  const gapPossible = has("connection.ended") && !has("session.closed");
  if (gapPossible) for (const u of open.values()) u.possiblyIncomplete = true;
  return { utterances: utterances.map((u) => ({ ...u, text: u.text.trim() })), gapPossible };
}

function isDelta(e: { type: string }): e is TranscriptDelta {
  return (
    e.type === "session.input_transcript.delta" || e.type === "session.output_transcript.delta"
  );
}
