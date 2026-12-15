const test = require('node:test');
const assert = require('node:assert/strict');
const { createLiveTools, toolOutput } = require('../live-tools');

function setup(executeTool, options = {}) {
    const sent = [], errors = [], busy = [];
    const bridge = createLiveTools({ send: e => sent.push(e), executeTool, onError: e => errors.push(e), onBusy: b => busy.push(b), ...options });
    const event = e => bridge.handle({ type: 'response.event', delegation_id: 'd1', event: e });
    event({ type: 'response.created', response: { id: 'r1' } });
    const call = (id, args = '{}') => event({ type: 'response.output_item.done', item: { type: 'function_call', call_id: id, name: 'test', arguments: args } });
    const complete = () => event({ type: 'response.completed', response: { id: 'r1', output: [] } });
    return { bridge, sent, errors, busy, event, call, complete };
}

test('all tool results are returned in order before continuation, including failures and images', async () => {
    const image = [{ type: 'input_image', image_url: 'data:image/png;base64,AAAA', detail: 'auto' }];
    let count = 0;
    const t = setup(async () => { if (++count === 1) throw new Error('Denied'); return image; });
    t.call('a'); t.call('b'); t.call('bad', '{');
    t.complete(); t.complete();
    await t.bridge.idle();
    assert.equal(count, 2);
    assert.equal(t.sent.length, 4);
    assert.equal(JSON.parse(t.sent[0].item.output).error, 'Denied');
    assert.deepEqual(t.sent[1].item.output, image);
    assert.equal(JSON.parse(t.sent[2].item.output).ok, false);
    assert.equal(t.sent[3].type, 'response.create');
    assert.deepEqual(t.errors, []);
});

test('cancellation suppresses late results and prevents queued calls from executing', async () => {
    let closed = false, release, count = 0;
    const t = setup(async () => { count++; await new Promise(resolve => { release = resolve; }); return 'done'; }, { isClosed: () => closed });
    t.call('a'); t.call('b'); t.complete();
    await new Promise(resolve => setImmediate(resolve));
    closed = true; release();
    await t.bridge.idle();
    assert.equal(count, 1);
    assert.deepEqual(t.sent, []);
});

test('tool budget stops execution and backend failures are reported', async () => {
    let count = 0;
    const t = setup(async () => { count++; return 'done'; }, { maxCalls: 1 });
    t.call('a'); t.call('b'); t.complete();
    await t.bridge.idle();
    assert.equal(count, 1);
    assert.match(t.errors[0].message, /limit/);
    assert.ok(!t.sent.some(e => e.type === 'response.create'));
    t.event({ type: 'response.failed', response: { error: { message: 'Failed' } } });
    assert.equal(t.errors[1].message, 'Failed');
});

test('image tool results stay structured while ordinary arrays remain JSON', () => {
    const image = [{ type: 'input_image', image_url: 'https://example.test/image.png', detail: 'auto' }];
    assert.equal(toolOutput('generateImage', {}, image), image);
    assert.equal(toolOutput('view_webpage', { action: 'screenshot' }, image), image);
    assert.equal(toolOutput('list_skills', {}, [1, 2]), '[1,2]');
    assert.equal(toolOutput('test', {}, undefined), '');
});
