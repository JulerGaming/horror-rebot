const API = 'https://api.cometapi.com/v1/videos';

async function generateCometVideo(prompt, {
    apiKey = process.env.COMETAPI_KEY || process.env.COMET_API_KEY,
    model = process.env.COMET_VIDEO_MODEL || 'doubao-seedance-2-0',
    fetchImpl = fetch,
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    timeoutMs = 15 * 60_000,
    maxBytes = 25 * 1024 * 1024,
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
