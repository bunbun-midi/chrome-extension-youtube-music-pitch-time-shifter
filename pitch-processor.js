// AudioWorklet processor for YouTube Music Audio Controls.
class YTMusicGranularPitch extends AudioWorkletProcessor {
  constructor() {
    super();

    this.size = Math.ceil(sampleRate * 0.5);
    this.buffers = [
      new Float32Array(this.size),
      new Float32Array(this.size)
    ];

    this.write = 0;
    this.phase = 0;
    this.ratio = 1;
    this.wet = 0;
    this.window = sampleRate * 0.08;
    this.minimumDelay = sampleRate * 0.02;

    // Portamento: pitch glides linearly in semitones toward target.
    this.current = 0;
    this.target = 0;
    this.step = 0;

    this.port.onmessage = event => {
      const data = event.data || {};
      if (!Number.isFinite(data.semitones)) return;

      this.target = Math.max(-24, Math.min(24, data.semitones));

      const glideMs = Number.isFinite(data.glide)
        ? Math.max(0, data.glide) : 0;
      const samples = glideMs / 1000 * sampleRate;

      if (samples < 1) {
        this.current = this.target;
        this.step = 0;
      } else {
        this.step = (this.target - this.current) / samples;
      }
    };
  }

  read(buffer, delay) {
    let position = (this.write - delay) % this.size;
    if (position < 0) position += this.size;

    const first = Math.floor(position);
    const fraction = position - first;
    const second = (first + 1) % this.size;

    return buffer[first] * (1 - fraction) +
           buffer[second] * fraction;
  }

  process(inputs, outputs) {
    const input = inputs[0] || [];
    const output = outputs[0];

    if (!output || !output.length) return true;

    for (let i = 0; i < output[0].length; i++) {
      if (this.current !== this.target) {
        this.current += this.step;

        if (
          this.step === 0 ||
          (this.step > 0 && this.current >= this.target) ||
          (this.step < 0 && this.current <= this.target)
        ) {
          this.current = this.target;
          this.step = 0;
        }
      }

      // Light smoothing on top of the glide to avoid clicks.
      const glideRatio = Math.pow(2, this.current / 12);
      this.ratio += (glideRatio - this.ratio) * 0.002;

      const active =
        Math.abs(this.target) > 0.00001 ||
        Math.abs(this.current) > 0.00001 ||
        Math.abs(this.ratio - 1) > 0.00001;

      this.wet += ((active ? 1 : 0) - this.wet) * 0.002;

      const phaseA = this.phase;
      const phaseB = (phaseA + 0.5) % 1;
      const weightA = Math.sin(Math.PI * phaseA) ** 2;
      const weightB = 1 - weightA;

      const delayA = this.minimumDelay + phaseA * this.window;
      const delayB = this.minimumDelay + phaseB * this.window;

      for (let channel = 0; channel < 2; channel++) {
        const source = input[channel] || input[0];
        const sample = source ? source[i] : 0;
        const buffer = this.buffers[channel];

        buffer[this.write] = sample;

        const shifted =
          this.read(buffer, delayA) * weightA +
          this.read(buffer, delayB) * weightB;

        if (output[channel]) {
          output[channel][i] =
            sample * (1 - this.wet) + shifted * this.wet;
        }
      }

      this.write = (this.write + 1) % this.size;
      this.phase += (1 - this.ratio) / this.window;
      this.phase -= Math.floor(this.phase);
    }

    return true;
  }
}

registerProcessor('ytmusic-granular-pitch', YTMusicGranularPitch);
