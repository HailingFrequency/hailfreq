import {
  DisconnectReason,
  RoomEvent,
  Track,
  type RemoteAudioTrack,
  type RemoteParticipant,
  type RemoteTrackPublication,
} from "livekit-client";
import type { Route } from "./fleet";
import { NetConnection } from "./NetConnection";

export type Grant = Route & { token: string };
export interface RadioOptions {
  url: string;
  identity: string;
  worker: () => Worker;
  receive: (net: string, from: string, track: RemoteAudioTrack, encrypted: boolean) => () => void;
  failure: (reason: string) => void;
  receptionChanged?: () => void;
}

/** One station, multiple independently keyed nets, at most one outgoing track.
 * Only use grants from an authorized device plan. SDK identity is a routing hint,
 * not cryptographic proof of who is speaking. */
export class ShipRadio {
  private readonly links = new Map<
    string,
    { grant: Grant; connection: NetConnection; close: () => Promise<void> }
  >();
  private readonly opts: RadioOptions;
  private readonly incoming = new Set<{net:string;from:string}>();
  get receiving() {
    return [...this.incoming];
  }
  // Presence is scoped to a granted circuit, never inferred from a Matrix
  // membership or an operator's job title. A held PTT can carry silence.
  peerState(net: string, id: string) {
    const link = this.links.get(net);
    if (this.blocked || !link || !(link.grant.receiveFrom.includes(id) || link.grant.audience.includes(id))) return "Not seen";
    const peer = link.connection.rawRoom.remoteParticipants.get(id);
    if (!peer) return "Not seen";
    if (!this.receiving.some(r => r.net === net && r.from === id)) return "Connected";
    return peer.isSpeaking ? "Speaking" : "Receiving";
  }
  private pending: Promise<void> = Promise.resolve();
  private active?: { net: string; track: MediaStreamTrack; published: boolean };
  private blocked = false;

  constructor(opts: RadioOptions) {
    this.opts = opts;
  }
  get nets() {
    return [...this.links.keys()];
  }
  get tx() {
    return this.active?.net ?? null;
  }
  get published() {
    return this.active?.published === true;
  }
  private fail(message: string) {
    if (this.blocked) return;
    this.blocked = true;
    void this.release();
    this.opts.failure(message);
  }

  async join(grant: Grant, key: Uint8Array) {
    const { net, receiveFrom } = grant;
    if (this.blocked || this.links.has(net) || key.byteLength !== 32) throw Error("Invalid radio join");
    const worker = this.opts.worker();
    const connection = new NetConnection({ e2ee: { keyBytes: key, worker } });
    const room = connection.rawRoom;
    const attached = new Map<string, () => void>();
    let closing = false;
    const allowed = (pub: RemoteTrackPublication, peer: RemoteParticipant) =>
      pub.kind === Track.Kind.Audio &&
      pub.source === Track.Source.Microphone &&
      pub.isEncrypted &&
      receiveFrom.includes(peer.identity);
    const select = (pub: RemoteTrackPublication, peer: RemoteParticipant) => {
      if (!closing && !this.blocked && allowed(pub, peer)) pub.setSubscribed(true);
    };
    const refreshPeers = () => {
      if (!closing && !this.blocked) this.opts.receptionChanged?.();
    };
    room.on(RoomEvent.ParticipantConnected, refreshPeers);
    room.on(RoomEvent.ParticipantDisconnected, refreshPeers);
    room.on(RoomEvent.ActiveSpeakersChanged, refreshPeers);
    room.on(RoomEvent.TrackPublished, select);
    room.on(RoomEvent.TrackSubscribed, (track, pub, peer) => {
      if (closing || this.blocked || !allowed(pub, peer)) {
        pub.setSubscribed(false);
        if (!closing) this.fail("Unexpected track on " + net);
        return;
      }
      attached.get(pub.trackSid)?.();
      const detach = this.opts.receive(net, peer.identity, track as RemoteAudioTrack, pub.isEncrypted);
      const source = { net, from: peer.identity };
      this.incoming.add(source);
      attached.set(pub.trackSid, () => {
        if (!this.incoming.delete(source)) return;
        detach();
        this.opts.receptionChanged?.();
      });
      this.opts.receptionChanged?.();
    });
    room.on(RoomEvent.TrackUnsubscribed, (_, pub) => {
      attached.get(pub.trackSid)?.();
      attached.delete(pub.trackSid);
    });
    // Only controlled labels: raw browser/SDK errors can contain authenticated URLs.
    const lost = (cause: string) => {
      if (!closing) this.fail(`Radio interrupted · ${cause} · ${net}`);
    };
    // LiveKit emits Disconnected before rejecting connect(). Its generic reason
    // otherwise hides whether signaling completed before the transport failed.
    let phase: "signaling" | "media" | "connected" = "signaling";
    room
      .on(RoomEvent.SignalConnected, () => { phase = "media"; })
      .on(RoomEvent.Connected, () => { phase = "connected"; })
      .on(RoomEvent.Reconnecting, () => lost("Reconnecting"))
      .on(RoomEvent.SignalReconnecting, () => lost("Signaling interrupted"))
      .on(RoomEvent.Disconnected, (reason) => {
        if (reason === DisconnectReason.UNKNOWN_REASON || reason == null) {
          if (phase === "media") return lost("Signaling connected, voice path failed");
          if (phase === "signaling") return lost("Signaling did not finish");
          return lost("Connection lost after join");
        }
        const label = typeof reason === "number" ? DisconnectReason[reason] : undefined;
        lost(label ?? "Disconnected");
      })
      .on(RoomEvent.EncryptionError, () => lost("Audio encryption error"));
    worker.addEventListener("error", () => lost("Encryption worker error"));
    const close = async () => {
      if (closing) return;
      closing = true;
      for (const detach of attached.values()) detach();
      attached.clear();
      try {
        await connection.disconnect();
      } finally {
        worker.terminate();
      }
    };
    this.links.set(net, { grant, connection, close });
    try {
      await connection.connectShipRadio(this.opts.url, grant.token);
      if (
        closing ||
        this.blocked ||
        room.name !== net ||
        room.localParticipant.identity !== this.opts.identity
      ) {
        throw Error("Radio session mismatch");
      }
      for (const peer of room.remoteParticipants.values()) {
        for (const pub of peer.audioTrackPublications.values()) select(pub, peer);
      }
    } catch (error) {
      this.links.delete(net);
      await close();
      throw error;
    }
  }

  /** Takes ownership of a fresh, disposable track; stop it synchronously even during negotiation. */
  transmit(net: string, track: MediaStreamTrack): Promise<void> {
    const link = this.links.get(net);
    if (
      this.active ||
      this.blocked ||
      !link?.grant.publish ||
      track.kind !== "audio" ||
      link.connection.connectionState !== "connected" ||
      !link.connection.rawRoom.localParticipant.isE2EEEnabled ||
      !link.connection.rawRoom.isE2EEEnabled
    ) {
      track.stop();
      return Promise.reject(Error("Not a ready talk route"));
    }
    const request = { net, track, published: false };
    this.active = request;
    this.pending = this.pending.then(async () => {
      if (this.active !== request || this.blocked) return;
      try {
        await link.connection.startMicPublishing(track);
        if (this.active === request) request.published = true;
      } catch (error) {
        if (this.active === request) {
          this.fail("Publish failed");
          throw error;
        }
      }
    });
    return this.pending;
  }

  release(): Promise<void> {
    const request = this.active;
    if (request) {
      this.active = undefined;
      request.track.stop();
      const link = this.links.get(request.net);
      this.pending = this.pending
        .catch(() => {})
        .then(async () => {
          try {
            // Full shutdown disconnects the room and removes all publications.
            if (!this.blocked) await link?.connection.stopMicPublishing();
          } catch {
            this.fail("Unable to close transmission");
          }
        });
    }
    return this.pending;
  }

  async leave(net: string) {
    const link = this.links.get(net);
    if (!link) return;
    const stopped = this.active?.net === net ? this.release() : Promise.resolve();
    this.links.delete(net);
    await stopped;
    await link.close();
  }
  async close() {
    this.blocked = true;
    // Stop local audio synchronously, but don't wait for a pending publish:
    // it can depend on a reconnection that only disconnect() will cancel.
    void this.release().catch(() => {});
    await Promise.all(this.nets.map((net) => this.leave(net)));
  }
}
