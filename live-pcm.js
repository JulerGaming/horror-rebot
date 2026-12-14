const LIVE_RATE = 24000;
const FRAME_BYTES = LIVE_RATE * 2 * 40 / 1000;

// Blackman-windowed sinc half-band filter. At a 2:1 ratio, alternate
// coefficients are zero except the centre tap. Keep the other 32 taps.
const taps = Float64Array.from({ length: 32 }, (_, i) => {
    const x = i - 15.5;
    const theta = Math.PI * x / 15.5;
    return Math.sin(Math.PI * x) / (Math.PI * x) *
        (0.42 + 0.5 * Math.cos(theta) + 0.08 * Math.cos(2 * theta));
});
const gain = taps.reduce((a, b) => a + b);
for (let i = 0; i < taps.length; i++) taps[i] /= gain;

function clamp(value) {
    return Math.max(-32768, Math.min(32767, Math.round(value)));
}

function filter() {
    const history = new Float64Array(32);
    let cursor = 0, initialized = false;
    return (sample, delay) => {
        if (!initialized) {
            history.fill(sample);
            initialized = true;
        }
        cursor = (cursor + 1) & 31;
        history[cursor] = sample;
        if (delay) return history[(cursor - delay) & 31];
        let value = 0;
        for (let i = 0; i < 32; i++) value += taps[i] * history[(cursor - i) & 31];
        return value;
    };
}

function discordAudio() {
    const delay = filter(), interpolate = filter();
    return bytes => {
        if (bytes.length % 2) throw new Error("Invalid Live PCM frame");
        const stereo = Buffer.allocUnsafe(bytes.length * 4);
        for (let i = 0; i < bytes.length; i += 2) {
            const sample = bytes.readInt16LE(i);
            const mid = clamp(interpolate(sample));
            const original = delay(sample, 15);
            stereo.writeInt16LE(mid, i * 4);
            stereo.writeInt16LE(mid, i * 4 + 2);
            stereo.writeInt16LE(original, i * 4 + 4);
            stereo.writeInt16LE(original, i * 4 + 6);
        }
        return stereo;
    };
}

function microphoneAudio() {
    const delay = filter(), lowpass = filter();
    return pcm => {
        if (pcm.length % 8) throw new Error("Invalid Discord PCM frame");
        const mono = Buffer.allocUnsafe(pcm.length / 4);
        for (let i = 0; i < pcm.length; i += 8) {
            const even = (pcm.readInt16LE(i) + pcm.readInt16LE(i + 2)) / 2;
            const odd = (pcm.readInt16LE(i + 4) + pcm.readInt16LE(i + 6)) / 2;
            mono.writeInt16LE(clamp((lowpass(even) + delay(odd, 16)) / 2), i / 4);
        }
        return mono;
    };
}

module.exports = { LIVE_RATE, FRAME_BYTES, discordAudio, microphoneAudio };
