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
