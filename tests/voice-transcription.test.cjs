const test = require('node:test');
const assert = require('node:assert/strict');
const { prepareSpeech, filterTranscript, transcribeSpeech } = require('../voice-transcription');
function tone(seconds, amplitude = 2000) {
    const pcm = Buffer.alloc(Math.round(seconds * 48000) * 4);
    for (let i = 0; i < pcm.length / 4; i++) {
        const sample = Math.round(amplitude * Math.sin(2 * Math.PI * 440 * i / 48000));
        pcm.writeInt16LE(sample, i * 4);
        pcm.writeInt16LE(sample, i * 4 + 2);
    }
    return pcm;
}
test('silence, DC offset, very weak audio and isolated clicks are skipped', async () => {
    const dc = Buffer.alloc(48000 * 4, 10);
    const click = Buffer.alloc(48000 * 4);
    click.writeInt16LE(32767, 100);
    for (const pcm of [Buffer.alloc(0), Buffer.alloc(48000 * 4), dc, tone(1, 50), click]) {
        assert.equal(prepareSpeech(pcm), null);
        assert.equal(await transcribeSpeech(pcm, { client: null, toFile: null, pcmToWav: null }), '');
    }
});
test('speech retains padding and the original samples without amplifying noise', () => {
    const speech = tone(0.5);
    const silence = Buffer.alloc(48000 * 4);
    const result = prepareSpeech(Buffer.concat([silence, speech, silence]));
    assert.ok(Math.abs(result.voicedSeconds - 0.5) < 0.05);
    assert.equal(result.pcm.length, Math.round((0.2 + 0.5 + 0.2) * 48000 * 4));
    assert.deepEqual(result.pcm.subarray(0.2 * 48000 * 4, 0.7 * 48000 * 4), speech);
});
test('uncertain language, excessive text and repetition loops are rejected', () => {
    assert.equal(filterTranscript({ text: 'invented', languages: [] }, 1), '');
    assert.equal(filterTranscript({ text: '...', languages: [{ code: 'en' }] }, 1), '');
    assert.equal(filterTranscript({ text: 'words '.repeat(100) }, 0.5), '');
    assert.equal(filterTranscript({ text: 'Thank you for watching. '.repeat(4) }, 10), '');
    assert.equal(filterTranscript({ text: 'Thank you for watching.' }, 2), 'Thank you for watching.');
    assert.equal(filterTranscript({ text: 'Hola, ¿puedes crear una imagen?', languages: [{ code: 'es' }] }, 2), 'Hola, ¿puedes crear una imagen?');
});
test('transcription uses the current model, trimmed audio and filtered output', async () => {
    let request;
    const result = await transcribeSpeech(tone(1), {
        pcmToWav: pcm => pcm,
        toFile: async bytes => bytes,
        client: { audio: { transcriptions: { create: async args => {
            request = args;
            return { text: '  Hello Bismuth  ', languages: [{ code: 'en' }] };
        } } } },
    });
    assert.equal(result, 'Hello Bismuth');
    assert.equal(request.model, 'gpt-transcribe');
    assert.match(request.prompt, /only audible speech/);
    assert.ok(Buffer.isBuffer(request.file));
});
