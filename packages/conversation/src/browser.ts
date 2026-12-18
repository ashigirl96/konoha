import { RecordedEvent } from "./contract";

export class Outbox<T> {
  private pending: T[] = [];
  private draining?: Promise<void>;

  constructor(
    private readonly send: (batch: T[]) => Promise<void>,
    private readonly onChange: () => void,
    private readonly retryMs = 1000,
  ) {}

  get unsaved() {
    return this.pending.length;
  }

  push(item: T) {
    this.pending.push(item);
    this.onChange();
    void this.drain();
  }

  // Resolves once the Host has acknowledged everything pushed so far; never gives up.
  drain(): Promise<void> {
    this.draining ??= (async () => {
      while (this.pending.length > 0) {
        const batch = this.pending.slice();
        try {
          await this.send(batch);
          this.pending.splice(0, batch.length);
          this.onChange();
        } catch {
          await new Promise((resolve) => setTimeout(resolve, this.retryMs));
        }
      }
    })().finally(() => {
      this.draining = undefined;
    });
    return this.draining;
  }
}

export type LiveCallApi = {
  connect(offerSdp: string): Promise<{ connectionId: string; answerSdp: string }>;
  record(connectionId: string, events: RecordedEvent[]): Promise<void>;
  end(connectionId: string): Promise<void>;
};

export type LiveCallState = {
  status: "connecting" | "live" | "closing" | "ended" | "lost" | "failed";
  mic: "pending" | "on" | "denied";
  muted: boolean;
  unsaved: number;
  error?: string;
};

const closeTimeoutMs = 15_000;
const iceTimeoutMs = 10_000;

export class LiveCall {
  state: LiveCallState = { status: "connecting", mic: "pending", muted: false, unsaved: 0 };
  private readonly pc = new RTCPeerConnection();
  private readonly channel = this.pc.createDataChannel("oai-events");
  private readonly audio = new Audio();
  private readonly closed = Promise.withResolvers<void>();
  private readonly outbox: Outbox<RecordedEvent>;
  private mic?: MediaStream;
  private connectionId?: string;
  private finishing?: Promise<void>;
  private lastFragment?: string;
  private bookmarkPending = false;

  constructor(
    private readonly api: LiveCallApi,
    private readonly onChange: (state: LiveCallState) => void,
  ) {
    this.outbox = new Outbox(
      (batch) => this.api.record(this.connectionId!, batch),
      () => this.update({ unsaved: this.outbox.unsaved }),
    );
    this.audio.autoplay = true;
    this.pc.ontrack = (e) => {
      this.audio.srcObject = e.streams[0] ?? new MediaStream([e.track]);
    };
    this.channel.onmessage = (m) => this.receive(JSON.parse(String(m.data)) as { type: string });
    this.channel.onclose = () => {
      this.closed.resolve();
      if (this.state.status === "live") void this.finish("lost");
    };
    this.pc.onconnectionstatechange = () => {
      if (this.pc.connectionState === "failed" && this.state.status === "live")
        void this.finish("lost");
    };
  }

  async start() {
    try {
      this.mic = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      this.cleanup();
      return this.update({ status: "failed", mic: "denied", error: String(e) });
    }
    this.update({ mic: "on" });
    for (const track of this.mic.getTracks()) this.pc.addTrack(track, this.mic);
    try {
      await this.pc.setLocalDescription(await this.pc.createOffer());
      await this.iceGathered();
      const { connectionId, answerSdp } = await this.api.connect(this.pc.localDescription!.sdp);
      this.connectionId = connectionId;
      await this.pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
    } catch (e) {
      this.cleanup();
      this.update({ status: "failed", error: String(e) });
    }
  }

  setMuted(muted: boolean) {
    for (const track of this.mic?.getTracks() ?? []) track.enabled = !muted;
    this.update({ muted });
  }

  // Marks the fragment heard last, so a press mid-utterance lands on that utterance once it is whole.
  bookmark() {
    if (!this.lastFragment) {
      this.bookmarkPending = true;
      return;
    }
    this.bookmarkPending = false;
    this.outbox.push({
      type: "bookmark.shortcut",
      id: crypto.randomUUID(),
      event_id: this.lastFragment,
    });
  }

  async hangUp() {
    if (this.state.status !== "live") return this.finish("ended");
    this.update({ status: "closing" });
    this.channel.send(JSON.stringify({ type: "session.close" }));
    // Keep media and channel open so the remaining transcript arrives before session.closed.
    await Promise.race([
      this.closed.promise,
      new Promise((resolve) => setTimeout(resolve, closeTimeoutMs)),
    ]);
    await this.finish("ended");
  }

  private receive(event: { type: string }) {
    if (event.type === "session.started") this.update({ status: "live" });
    if (event.type === "session.closed") this.closed.resolve();
    const recorded = RecordedEvent.safeParse(event);
    // Bookmarks and sections come only from this app, never from the server.
    if (
      !recorded.success ||
      recorded.data.type === "bookmark.shortcut" ||
      recorded.data.type === "section.started"
    )
      return;
    this.outbox.push(recorded.data);
    if (recorded.data.type !== "session.closed") {
      this.lastFragment = recorded.data.event_id;
      if (this.bookmarkPending) this.bookmark();
    }
  }

  private finish(status: "ended" | "lost") {
    this.finishing ??= (async () => {
      this.cleanup();
      if (this.connectionId) {
        this.update({ status: "closing" });
        await this.outbox.drain();
        await this.api.end(this.connectionId);
      }
      this.update({ status });
    })();
    return this.finishing;
  }

  private cleanup() {
    for (const track of this.mic?.getTracks() ?? []) track.stop();
    this.pc.close();
    this.audio.srcObject = null;
  }

  private iceGathered() {
    return new Promise<void>((resolve) => {
      if (this.pc.iceGatheringState === "complete") return resolve();
      this.pc.onicegatheringstatechange = () => {
        if (this.pc.iceGatheringState === "complete") resolve();
      };
      setTimeout(resolve, iceTimeoutMs);
    });
  }

  private update(patch: Partial<LiveCallState>) {
    this.state = { ...this.state, ...patch };
    this.onChange(this.state);
  }
}
