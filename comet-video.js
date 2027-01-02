const API = 'https://api.cometapi.com/v1/videos';

async function generateCometVideo(prompt, {
    apiKey = process.env.COMETAPI_KEY || process.env.COMET_API_KEY,
    model = process.env.COMET_VIDEO_MODEL || 'doubao-seedance-2-0',
    fetchImpl = fetch,
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    timeoutMs = 15 * 60_000,
    maxBytes = 25 * 1024 * 1024,
    referenceUrls = [],
    referenceImageBufs = [],
    referenceVideoUrls = [],
    screenshotBuffers = new Map(),
} = {}) {
    if (!apiKey) throw new Error('Set COMETAPI_KEY to enable video generation.');
    if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('A video prompt is required.');
    const deadline = Date.now() + timeoutMs;
    const headers = { Authorization: `Bearer ${apiKey}` };
    const request = async (url, options = {}) => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error('Video generation timed out.');
        const response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(Math.min(remaining, 60_000)) });
        if (!response.ok) throw new Error(`Comet video request failed (HTTP ${response.status}).`);
        return response;
    };
    const form = new FormData();
    form.set('model', model);
    form.set('prompt', prompt);
    for (const values of [referenceUrls, referenceImageBufs, referenceVideoUrls]) {
        if (!Array.isArray(values)) throw new Error('Video reference inputs must be arrays.');
    }
    if (referenceUrls.length && referenceImageBufs.length) {
        throw new Error('Use image URLs or image buffers, not both in one video request.');
    }
    const imageCount = referenceUrls.length + referenceImageBufs.length;
    const legacy = /^doubao-seedance-1-[05]-pro$/.test(model);
    const seedance25 = model === 'seedance-2-5';
    if (imageCount > (legacy ? 1 : seedance25 ? 30 : 9) ||
        referenceVideoUrls.length > (legacy ? 0 : seedance25 ? 10 : 3)) {
        throw new Error('Too many references for the configured video model.');
    }
    const addUrls = (field, urls) => {
        for (const value of urls) {
            let url;
            try { url = new URL(value); } catch { throw new Error('Reference URLs must use HTTPS.'); }
            if (typeof value !== 'string' || url.protocol !== 'https:' || url.username || url.password) {
                throw new Error('Reference URLs must use HTTPS without credentials.');
            }
            form.append(field, value);
        }
    };
    addUrls('input_reference', referenceUrls);
    addUrls('reference_videos', referenceVideoUrls);
    for (let index = 0; index < referenceImageBufs.length; index++) {
        let value = referenceImageBufs[index];
        if (typeof value === 'string' && value.startsWith('screenshot:')) {
            if (!screenshotBuffers.has(value)) throw new Error('Unknown screenshot ID. Capture a screenshot in this reply first.');
            value = screenshotBuffers.get(value);
        }
        let bytes;
        if (Buffer.isBuffer(value)) bytes = value;
        else {
            if (typeof value !== 'string') throw new Error('Expected a Base64 image or screenshot ID.');
            const encoded = value.replace(/^data:image\/(?:png|jpeg|webp);base64,/i, '').replace(/\s/g, '');
            if (encoded.length > Math.ceil(20 * 1024 * 1024 / 3) * 4) throw new Error('Reference images must be at most 20 MiB.');
            if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 === 1) throw new Error('Invalid Base64 image reference.');
            bytes = Buffer.from(encoded, 'base64');
        }
        if (bytes.length > 20 * 1024 * 1024) throw new Error('Reference images must be at most 20 MiB.');
        let type, ext;
        if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) { type = 'image/png'; ext = 'png'; }
        else if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) { type = 'image/jpeg'; ext = 'jpg'; }
        else if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') { type = 'image/webp'; ext = 'webp'; }
        else throw new Error('Image references must contain PNG, JPEG, or WebP data.');
        form.append('input_reference', new Blob([bytes], { type }), `reference-${index}.${ext}`);
    }
    let job = await (await request(API, { method: 'POST', headers, body: form })).json();
    const id = job.id || job.task_id;
    if (!id) throw new Error('Comet did not return a video task ID.');
    const taskUrl = `${API}/${encodeURIComponent(id)}`;
    while (job.status !== 'completed') {
        if (['failed', 'cancelled', 'canceled', 'expired', 'error'].includes(job.status)) {
            throw new Error(`Comet video task ${id} ${job.status}.`);
        }
        if (Date.now() >= deadline) throw new Error(`Video generation timed out (task ${id}).`);
        await sleep(Math.min(5000, Math.max(0, deadline - Date.now())));
        job = await (await request(taskUrl, { headers })).json();
    }
    const videoUrl = job.video_url || job.result?.video_url;
    if (videoUrl && new URL(videoUrl).protocol !== 'https:') throw new Error('Comet returned an invalid video URL.');
    // Never send the API key to the provider's external media host.
    const response = await request(videoUrl || `${taskUrl}/content`, videoUrl ? {} : { headers });
    if (Number(response.headers.get('content-length')) > maxBytes) {
        await response.body?.cancel();
        throw new Error('Generated video exceeds the attachment size limit.');
    }
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
        length += chunk.length;
        if (length > maxBytes) throw new Error('Generated video exceeds the attachment size limit.');
        chunks.push(Buffer.from(chunk));
    }
    if (!length) throw new Error('Comet returned an empty video.');
    return Buffer.concat(chunks);
}

module.exports = { generateCometVideo };
