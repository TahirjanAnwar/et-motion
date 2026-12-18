// The noise gate of the Sound page for the preview (the export uses FFmpeg's agate with the same
// numbers): below the threshold the sound is turned down by "range"; attack and release in ms.
class EtmGate extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: "thr", defaultValue: -50, minValue: -100, maxValue: 0, automationRate: "k-rate" },
      { name: "range", defaultValue: -40, minValue: -100, maxValue: 0, automationRate: "k-rate" },
      { name: "att", defaultValue: 2, minValue: 0.01, maxValue: 1000, automationRate: "k-rate" },
      { name: "rel", defaultValue: 150, minValue: 1, maxValue: 5000, automationRate: "k-rate" },
    ];
  }
  constructor() { super(); this.env = 0; this.gain = 1; }
  process(inputs, outputs, p) {
    const inp = inputs[0], out = outputs[0];
    if (!inp || !inp.length) return true;
    const thr = Math.pow(10, p.thr[0] / 20), floor = Math.pow(10, p.range[0] / 20);
    const a = Math.exp(-1 / (sampleRate * p.att[0] / 1000)), r = Math.exp(-1 / (sampleRate * p.rel[0] / 1000));
    const n = inp[0].length, chs = inp.length;
    for (let i = 0; i < n; i++) {
      let pk = 0;
      for (let c = 0; c < chs; c++) { const v = Math.abs(inp[c][i]); if (v > pk) pk = v; }
      this.env = pk > this.env ? pk : this.env * r + pk * (1 - r);
      const want = this.env >= thr ? 1 : floor;
      this.gain = want > this.gain ? want + (this.gain - want) * a : want + (this.gain - want) * r;
      for (let c = 0; c < out.length; c++) out[c][i] = (inp[Math.min(c, chs - 1)][i] || 0) * this.gain;
    }
    return true;
  }
}
registerProcessor("etm-gate", EtmGate);
