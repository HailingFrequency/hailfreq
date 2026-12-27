export type Quality = {
  jitterMs?: number;
  rttMs?: number;
  lossPct?: number;
};

function milliseconds(seconds?: number) {
  if (seconds !== undefined && Number.isFinite(seconds) && seconds >= 0)
    return seconds * 1000;
}

function isCounter(value?: number): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}

function counters(audio: RTCInboundRtpStreamStats) {
  const {
    id,
    ssrc,
    timestamp,
    packetsReceived: received,
    packetsLost: lost,
  } = audio;
  if (isCounter(received) && isCounter(lost) && Number.isFinite(timestamp))
    return { id, ssrc, timestamp, received, lost };
}

// One baseline per attachment. Never put a report or its IDs on the signal.
export function receiverSample() {
  let previous: ReturnType<typeof counters>;
  return (report: RTCStatsReport | undefined, enabled: boolean) => {
    const audio: RTCInboundRtpStreamStats | undefined =
      report &&
      [...report.values()].find(
        (row) => row.type === "inbound-rtp" && row.kind === "audio",
      );
    const bytes = audio?.bytesReceived;
    if (!enabled || !audio || !report) {
      previous = undefined;
      return { bytes };
    }
    const transport = audio.transportId && report.get(audio.transportId);
    const pair =
      transport?.selectedCandidatePairId &&
      report.get(transport.selectedCandidatePairId);
    const quality: Quality = {
      jitterMs: milliseconds(audio.jitter),
      rttMs:
        pair?.type === "candidate-pair"
          ? milliseconds(pair.currentRoundTripTime)
          : undefined,
    };
    const next = counters(audio);
    if (
      previous &&
      next &&
      previous.id === next.id &&
      previous.ssrc === next.ssrc &&
      next.timestamp > previous.timestamp
    ) {
      const lost = next.lost - previous.lost;
      const received = next.received - previous.received;
      if (lost >= 0 && received >= 0 && lost + received > 0)
        quality.lossPct = (100 * lost) / (lost + received);
    }
    previous = next;
    return { bytes, quality };
  };
}
