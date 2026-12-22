// Declarative, in-memory media rendering. Never evaluates model-supplied code.
const RATE = 22050;
function number(value, min, max, label) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
        throw new Error(`${label} must be between ${min} and ${max}`);
    }
    return value;
}
function parse(value) {
    if (typeof value !== 'string' || Buffer.byteLength(value) > 65536) throw new Error('spec_json must be JSON text, at most 64 KiB');
    const spec = JSON.parse(value);
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new Error('Expected a JSON object');
    return spec;
}
function color(value) {
    if (typeof value !== 'string' || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value)) throw new Error('Colors must be #RRGGBB or #RRGGBBAA');
    return value;
}
function renderCanvas(spec) {
    const width = number(spec.width, 1, 2048, 'width');
    const height = number(spec.height, 1, 2048, 'height');
    if (!Number.isInteger(width) || !Number.isInteger(height)) throw new Error('Dimensions must be integers');
    if (!Array.isArray(spec.shapes) || spec.shapes.length > 500) throw new Error('Expected at most 500 shapes');
    const { createCanvas } = require('canvas');
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (spec.background != null) {
        ctx.fillStyle = color(spec.background);
        ctx.fillRect(0, 0, width, height);
    }
    for (const shape of spec.shapes) {
        if (!shape || typeof shape !== 'object') throw new Error('Invalid shape');
        const x = number(shape.x, -4096, 4096, 'x');
        const y = number(shape.y, -4096, 4096, 'y');
        ctx.fillStyle = ctx.strokeStyle = color(shape.color);
        switch (shape.type) {
        case 'rect':
            ctx.fillRect(x, y, number(shape.width, 0, 4096, 'shape width'), number(shape.height, 0, 4096, 'shape height'));
            break;
        case 'circle':
            ctx.beginPath();
            ctx.arc(x, y, number(shape.radius, 0, 4096, 'radius'), 0, Math.PI * 2);
            ctx.fill();
            break;
        case 'line':
            ctx.lineWidth = number(shape.lineWidth ?? 1, 0.1, 128, 'lineWidth');
            ctx.beginPath(); ctx.moveTo(x, y);
            ctx.lineTo(number(shape.x2, -4096, 4096, 'x2'), number(shape.y2, -4096, 4096, 'y2'));
            ctx.stroke();
            break;
        case 'text':
            if (typeof shape.text !== 'string' || shape.text.length > 2000) throw new Error('Text must be at most 2000 characters');
            ctx.font = `${number(shape.fontSize ?? 32, 1, 256, 'fontSize')}px sans-serif`;
            ctx.textBaseline = 'top';
            ctx.fillText(shape.text, x, y);
            break;
        default: throw new Error('Unknown shape type');
        }
    }
    return canvas.toBuffer('image/png');
}
function renderSound(spec) {
    const duration = number(spec.duration, 0.01, 30, 'duration');
    if (!Array.isArray(spec.notes) || spec.notes.length > 128) throw new Error('Expected at most 128 notes');
    const samples = new Float32Array(Math.ceil(duration * RATE));
    let work = 0;
    for (const note of spec.notes) {
        if (!note || typeof note !== 'object') throw new Error('Invalid note');
        const start = number(note.start ?? 0, 0, duration, 'start');
        const length = number(note.duration, 0.001, duration, 'note duration');
        if (start + length > duration + 1e-9) throw new Error('Note extends past sound duration');
        const frequency = number(note.frequency ?? 440, 20, 10000, 'frequency');
        const endFrequency = number(note.endFrequency ?? frequency, 20, 10000, 'endFrequency');
        const volume = number(note.volume ?? 0.3, 0, 1, 'volume');
        const wave = note.wave ?? 'sine';
        if (!['sine', 'square', 'triangle', 'sawtooth', 'noise'].includes(wave)) throw new Error('Unknown wave');
        const count = Math.ceil(length * RATE);
        work += count;
        if (work > RATE * 120) throw new Error('Combined note duration exceeds 120 seconds');
        const offset = Math.floor(start * RATE);
        const fade = Math.max(1, Math.min(Math.floor(RATE * 0.01), Math.floor(count / 2)));
        let phase = 0;
        for (let i = 0; i < count && offset + i < samples.length; i++) {
            const p = phase % 1;
            const value = wave === 'noise' ? Math.random() * 2 - 1
                : wave === 'square' ? (p < 0.5 ? 1 : -1)
                : wave === 'triangle' ? 1 - 4 * Math.abs(p - 0.5)
                : wave === 'sawtooth' ? 2 * p - 1 : Math.sin(2 * Math.PI * p);
            const envelope = Math.min(1, i / fade, (count - 1 - i) / fade);
            samples[offset + i] += value * volume * envelope;
            phase += (frequency + (endFrequency - frequency) * i / count) / RATE;
        }
    }
    let peak = 1;
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
    const wav = Buffer.alloc(44 + samples.length * 2);
    wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(RATE, 24); wav.writeUInt32LE(RATE * 2, 28);
    wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36);
    wav.writeUInt32LE(samples.length * 2, 40);
    for (let i = 0; i < samples.length; i++) wav.writeInt16LE(Math.round(samples[i] / peak * 32767), 44 + i * 2);
    return wav;
}
const tool = (name, description) => ({
    type: 'function', name, description, strict: true,
    parameters: { type: 'object', properties: {
        name: { type: 'string', description: 'Output basename, 1–64 letters, digits, underscores or hyphens, without extension.' },
        spec_json: { type: 'string', description: 'Declarative JSON specification; no JavaScript.' },
    }, required: ['name', 'spec_json'], additionalProperties: false },
});
const renderTools = [
    tool('render_canvas', 'Built-in native PNG renderer. Prefer this for drawings, diagrams, icons and procedural graphics without editing source or running commands. spec_json: {width,height,background?,shapes:[]}; integer dimensions 1–2048; background omitted for transparency. Up to 500 shapes, each with type,x,y,color (#RRGGBB or #RRGGBBAA). Types: rect adds width,height; circle adds radius; line adds x2,y2,lineWidth (default 1); text adds text,fontSize (default 32, sans-serif, top-left origin). Drawn in array order. Queues a PNG attachment for this reply.'),
    tool('render_sound', 'Built-in native WAV synthesizer for sound effects and simple music without editing source or running commands. spec_json: {duration,notes:[]}; duration 0.01–30 seconds; up to 128 notes and 120 seconds combined note duration. Notes: {start:0,duration,frequency:440,endFrequency?:440,volume:0.3,wave:"sine"}; wave sine/square/triangle/sawtooth/noise, frequency 20–10000 Hz, volume 0–1. Notes may overlap; endFrequency makes a linear pitch sweep. Short fades and peak normalization applied. Queues a mono 22050 Hz 16-bit WAV attachment; does not play in the voice channel.'),
];
function renderHandlers(queue) {
    return Object.fromEntries([
        ['render_canvas', renderCanvas, 'png'], ['render_sound', renderSound, 'wav'],
    ].map(([toolName, render, extension]) => [toolName, async ({ name, spec_json }) => {
        if (typeof name !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(name)) throw new Error('Invalid output basename');
        const attachment = render(parse(spec_json));
        if (attachment.length > 8 * 1024 * 1024) throw new Error('Rendered file exceeds 8 MiB');
        const filename = `${name}.${extension}`;
        queue({ attachment, name: filename });
        return { ok: true, filename, bytes: attachment.length, status: 'queued for attachment delivery' };
    }]));
}
module.exports = { renderCanvas, renderSound, renderTools, renderHandlers };
