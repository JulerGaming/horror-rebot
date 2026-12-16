const RATE = 48000;
const CHANNELS = 2;
const FRAME_SAMPLES = RATE / 50; // 20 ms
const FRAME_BYTES = FRAME_SAMPLES * CHANNELS * 2;

function prepareSpeech(pcm) {
    if (!Buffer.isBuffer(pcm) || pcm.length % 4 !== 0) throw new Error('Expected stereo 48 kHz PCM16 audio');
    let first = -1, last = -1, voicedFrames = 0;
    for (let offset = 0; offset < pcm.length; offset += FRAME_BYTES) {
        const samples = Math.min(FRAME_BYTES, pcm.length - offset) / 4;
        let audible = false;
        for (let channel = 0; channel < CHANNELS; channel++) {
            let sum = 0, squares = 0, min = 32767, max = -32768;
            for (let i = 0; i < samples; i++) {
                const sample = pcm.readInt16LE(offset + i * 4 + channel * 2);
                sum += sample; squares += sample * sample;
                min = Math.min(min, sample); max = Math.max(max, sample);
            }
            // Remove DC offset when estimating energy. Constant PCM is not speech.
            const rms = Math.sqrt(Math.max(0, squares / samples - (sum / samples) ** 2));
            if (rms >= 160 && max - min >= 500) audible = true;
        }
        if (audible) {
            if (first < 0) first = offset;
            last = offset + samples * 4;
            voicedFrames++;
        }
    }
    // A brief click, silence, or a near-silent noise floor must never reach STT.
    if (voicedFrames < 10) return null;
    const padding = FRAME_BYTES * 10; // Keep 200 ms around speech, including consonants.
    return {
        pcm: pcm.subarray(Math.max(0, first - padding), Math.min(pcm.length, last + padding)),
        voicedSeconds: voicedFrames / 50,
    };
}

function filterTranscript(result, voicedSeconds) {
    const text = typeof result?.text === 'string' ? result.text.trim() : '';
    if (!text || !/[\p{L}\p{N}]/u.test(text)) return '';
    // gpt-transcribe reports [] when it cannot reliably identify a language.
    if (Array.isArray(result.languages) && result.languages.length === 0) return '';
    if (text.length > Math.max(100, voicedSeconds * 80)) return '';
    const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    // Reject obvious decoder loops, without a blacklist of real spoken phrases.
    if (words.length >= 12) {
        for (let size = 1; size <= 8; size++) {
            for (let start = 0; start + size * 4 <= words.length; start++) {
                const phrase = words.slice(start, start + size).join(' ');
                let repeats = 1;
                while (start + size * (repeats + 1) <= words.length &&
                    words.slice(start + size * repeats, start + size * (repeats + 1)).join(' ') === phrase) repeats++;
                if (repeats >= 4 && size * repeats >= words.length * 0.75) return '';
            }
        }
    }
    return text;
}

async function transcribeSpeech(pcm, { client, toFile, pcmToWav }) {
    const speech = prepareSpeech(pcm);
    if (!speech) return '';
    const file = await toFile(pcmToWav(speech.pcm), 'speech.wav', { type: 'audio/wav' });
    const result = await client.audio.transcriptions.create({
        file, model: 'gpt-transcribe',
        prompt: 'A Discord voice conversation. Transcribe only audible speech verbatim in its original language. Do not invent words for silence, noise or unintelligible audio. Do not answer the speaker or add commentary.',
    });
    return filterTranscript(result, speech.voicedSeconds);
}

module.exports = { prepareSpeech, filterTranscript, transcribeSpeech };
