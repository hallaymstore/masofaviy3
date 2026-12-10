// Only audio-level samples count towards promotion. A dominant-speaker change
// alone may describe the last person who spoke before a long silence.
export class StagePolicy {
  peerId = '';
  private candidate = '';
  private since = 0;
  private last = 0;

  sample(id: string, now: number) {
    if (!id || id !== this.candidate || now - this.last > 750) {
      this.candidate = id;
      this.since = now;
      this.peerId = '';
    }
    this.last = now;
    if (now - this.since >= 3500) this.peerId = id;
    return this.peerId;
  }

  expire(now: number) {
    if (now - this.last >= 1500) this.sample('', now);
    return this.peerId;
  }
}

export function playbackLevel(host: boolean, studentCount: number, duck: number) {
  const studentMix = Math.min(0.76, 0.95 / Math.sqrt(Math.max(1, Math.min(6, studentCount))));
  return (host ? 1 : studentMix) * Math.max(0, Math.min(1, duck));
}

export const voiceGate = { open: 12, holdMs: 290, sfuThreshold: -46 };
