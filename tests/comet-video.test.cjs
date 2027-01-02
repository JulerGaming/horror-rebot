const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateCometVideo } = require('../comet-video');

function mockSequence(responses) {
    const calls = [];
    return {
        calls,
        fetchImpl: async (url, options) => {
            calls.push({ url, options });
            assert.ok(responses.length, 'Unexpected request');
            const value = responses.shift();
            return value instanceof Response ? value : Response.json(value);
        },
        apiKey: 'test-key', sleep: async () => {},
    };
}

test('submits, polls, and downloads without leaking credentials to media host', async () => {
    const mock = mockSequence([
        { id: 'job/1', status: 'queued' },
        { status: 'in_progress' },
        { status: 'completed', video_url: 'https://media.example/video.mp4' },
        new Response('video bytes'),
    ]);
    assert.equal((await generateCometVideo('A paper airplane', mock)).toString(), 'video bytes');
    assert.equal(mock.calls[0].options.body.get('prompt'), 'A paper airplane');
    assert.equal(mock.calls[1].url, 'https://api.cometapi.com/v1/videos/job%2F1');
    assert.equal(mock.calls[3].options.headers, undefined);
});

test('uses authenticated content endpoint when no media URL is returned', async () => {
    const mock = mockSequence([{ task_id: 'job', status: 'completed' }, new Response('video')]);
    await generateCometVideo('A scene', mock);
    assert.equal(mock.calls[1].url, 'https://api.cometapi.com/v1/videos/job/content');
    assert.equal(mock.calls[1].options.headers.Authorization, 'Bearer test-key');
});

test('reports failed jobs and HTTP failures', async () => {
    await assert.rejects(generateCometVideo('scene', mockSequence([{ id: 'job', status: 'failed' }])), /failed/);
    await assert.rejects(generateCometVideo('scene', mockSequence([new Response('', { status: 401 })])), /HTTP 401/);
});

test('rejects missing credentials, empty prompts, missing task IDs and timeouts', async () => {
    await assert.rejects(generateCometVideo('scene', { apiKey: '' }), /COMETAPI_KEY/);
    await assert.rejects(generateCometVideo('', { apiKey: 'test' }), /prompt/);
    await assert.rejects(generateCometVideo('scene', mockSequence([{}])), /task ID/);
    await assert.rejects(generateCometVideo('scene', { ...mockSequence([]), timeoutMs: 0 }), /timed out/);
});

test('bounds downloaded video size even without content-length', async () => {
    const mock = mockSequence([{ id: 'job', status: 'completed' }, new Response('too large')]);
    await assert.rejects(generateCometVideo('scene', { ...mock, maxBytes: 2 }), /size limit/);
});

test('sends image and video URLs as separate repeated fields in order', async () => {
    const mock = mockSequence([{ id: 'job', status: 'completed' }, new Response('video')]);
    const referenceUrls = ['https://example.com/one.png', 'https://example.com/two.jpg'];
    const referenceVideoUrls = ['https://example.com/motion.mp4'];
    await generateCometVideo('Use @Image1 and @Video1', { ...mock, referenceUrls, referenceVideoUrls });
    const form = mock.calls[0].options.body;
    assert.deepEqual(form.getAll('input_reference'), referenceUrls);
    assert.deepEqual(form.getAll('reference_videos'), referenceVideoUrls);
    assert.equal(mock.calls.length, 2, 'References should be fetched by Comet, not locally');
});

test('uploads Base64 and resolved screenshots as typed files', async () => {
    const mock = mockSequence([{ id: 'job', status: 'completed' }, new Response('video')]);
    const { createCanvas } = require('canvas');
    const png = createCanvas(16, 16).toBuffer('image/png');
    await generateCometVideo('Animate these', {
        ...mock,
        referenceImageBufs: ['screenshot:1', `data:image/png;base64,${png.toString('base64')}`],
        screenshotBuffers: new Map([['screenshot:1', png.toString('base64')]]),
    });
    const files = mock.calls[0].options.body.getAll('input_reference');
    assert.equal(files.length, 2);
    for (const file of files) {
        assert.equal(file.type, 'image/png');
        assert.deepEqual(Buffer.from(await file.arrayBuffer()), png);
    }
});

test('rejects invalid references before submitting a paid task', async () => {
    for (const options of [
        { referenceUrls: 'https://example.com/a.png' },
        { referenceUrls: ['http://example.com/a.png'] },
        { referenceVideoUrls: ['file:///video.mp4'] },
        { referenceUrls: ['https://example.com/a.png'], referenceImageBufs: ['abcd'] },
        { referenceImageBufs: ['screenshot:missing'] },
        { referenceImageBufs: ['invalid base64!'] },
        { referenceImageBufs: [Buffer.from('not an image')] },
        { referenceImageBufs: [Buffer.alloc(20 * 1024 * 1024 + 1)] },
        { referenceUrls: Array(10).fill('https://example.com/a.png') },
        { referenceVideoUrls: Array(4).fill('https://example.com/a.mp4') },
        { model: 'doubao-seedance-1-5-pro', referenceVideoUrls: ['https://example.com/a.mp4'] },
    ]) {
        const mock = mockSequence([]);
        await assert.rejects(generateCometVideo('scene', { ...mock, ...options }));
        assert.equal(mock.calls.length, 0);
    }
});
