const { test } = require('node:test');
const assert = require('node:assert/strict');
const { renderCanvas, renderSound, renderHandlers, renderTools } = require('../native-renderer');
const { loadImage, createCanvas } = require('canvas');

test('PNG preserves dimensions, transparency and ordered shapes', async () => {
    const png = renderCanvas({ width: 32, height: 24, shapes: [
        { type: 'rect', x: 0, y: 0, width: 10, height: 10, color: '#ff0000' },
        { type: 'circle', x: 5, y: 5, radius: 3, color: '#0000ff' },
        { type: 'line', x: 20, y: 0, x2: 20, y2: 10, color: '#ffffff' },
        { type: 'text', x: 0, y: 15, text: 'Hi', fontSize: 6, color: '#ffffff' },
    ] });
    const img = await loadImage(png);
    assert.equal(img.width, 32); assert.equal(img.height, 24);
    const ctx = createCanvas(32, 24).getContext('2d'); ctx.drawImage(img, 0, 0);
    assert.deepEqual([...ctx.getImageData(5, 5, 1, 1).data], [0, 0, 255, 255]);
    assert.deepEqual([...ctx.getImageData(1, 1, 1, 1).data], [255, 0, 0, 255]);
    assert.equal(ctx.getImageData(31, 0, 1, 1).data[3], 0);
});
test('WAV has valid PCM headers, timing, audible samples and silent endpoints', () => {
    const wav = renderSound({ duration: 1, notes: [{ start: 0.5, duration: 0.5, frequency: 440 }] });
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.toString('ascii', 8, 16), 'WAVEfmt ');
    assert.equal(wav.readUInt32LE(4), wav.length - 8);
    assert.equal(wav.readUInt16LE(22), 1);
    assert.equal(wav.readUInt32LE(24), 22050);
    assert.equal(wav.readUInt16LE(34), 16);
    assert.equal(wav.readUInt32LE(40), 44100);
    assert.ok(wav.subarray(44, 44 + 22050).every(byte => byte === 0));
    assert.ok(wav.subarray(44 + 22050).some(byte => byte !== 0));
    assert.equal(wav.readInt16LE(wav.length - 2), 0);
});
test('all waveforms and overlapping sweeps produce bounded audio', () => {
    for (const wave of ['sine', 'square', 'triangle', 'sawtooth', 'noise']) {
        const note = { duration: 0.1, frequency: 100, endFrequency: 1000, volume: 1, wave };
        const wav = renderSound({ duration: 0.1, notes: [note, note, note] });
        let peak = 0;
        for (let i = 44; i < wav.length; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)));
        assert.ok(peak > 0 && peak <= 32767);
    }
});
test('rejects excessive allocations and malformed drawing/audio instructions', () => {
    assert.throws(() => renderCanvas({ width: 1e9, height: 1, shapes: [] }));
    assert.throws(() => renderCanvas({ width: 1.5, height: 1, shapes: [] }));
    assert.throws(() => renderCanvas({ width: 1, height: 1, shapes: Array(501).fill({}) }));
    assert.throws(() => renderCanvas({ width: 1, height: 1, shapes: [{ type: 'eval', x: 0, y: 0, color: '#ffffff' }] }));
    assert.throws(() => renderSound({ duration: Infinity, notes: [] }));
    assert.throws(() => renderSound({ duration: 1, notes: [{ start: 0.9, duration: 0.5 }] }));
    assert.throws(() => renderSound({ duration: 1, notes: [{ duration: 1, wave: 'bad' }] }));
    assert.throws(() => renderSound({ duration: 30, notes: Array(5).fill({ duration: 30 }) }));
});
test('tool handlers queue binary files, reject paths and never queue invalid input', async () => {
    const files = [];
    const handlers = renderHandlers(file => files.push(file));
    assert.deepEqual(renderTools.map(tool => tool.name).sort(), Object.keys(handlers).sort());
    const result = await handlers.render_sound({ name: 'effect', spec_json: '{"duration":0.1,"notes":[]}' });
    assert.equal(result.filename, 'effect.wav'); assert.equal(files.length, 1);
    assert.ok(Buffer.isBuffer(files[0].attachment));
    await assert.rejects(handlers.render_sound({ name: '../escape', spec_json: '{}' }));
    await assert.rejects(handlers.render_canvas({ name: 'bad', spec_json: 'process.exit()' }));
    await assert.rejects(handlers.render_canvas({ name: 'bad', spec_json: ' '.repeat(65537) }));
    assert.equal(files.length, 1);
});
