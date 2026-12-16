const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { liveReply } = require("../live-voice");

function start(timeout = 500, onAudio, reasoningEffort, options = {}) {
    let socket;
    class Socket extends EventEmitter {
        constructor() {
            super();
            socket = this;
            this.readyState = 1;
            this.sent = [];
        }
        send(data) { this.sent.push(JSON.parse(data)); }
        receive(type, delta) { this.emit("message", JSON.stringify({ type, delta })); }
        close() { this.readyState = 3; this.emit("close"); }
        terminate() { this.close(); }
    }
    const control = new AbortController();
    const result = liveReply("123", "hello", control.signal, { Socket, gap: 5, timeout, onAudio, reasoningEffort, ...options });
    socket.emit("open");
    assert.deepEqual(socket.sent.map(e => e.type), ["session.start"]);
    assert.equal(socket.sent[0].session.audio.format.rate, 24000);
    socket.receive("session.started");
    assert.equal(socket.sent[1].type, "session.thinking.append");
    return { socket, result, control };
}

test("voice forwards supported effort to the reasoning model and otherwise uses its default", async () => {
    for (const effort of ["low", "none", undefined]) {
        const { socket, result } = start(500, undefined, effort);
        const backend = socket.sent[0].session.delegation.responses;
        assert.ok(!backend.tools.some(tool => tool.name === 'end_call'));
        assert.deepEqual(backend.reasoning, effort === "low" ? { effort } : undefined);
        socket.receive("session.output_transcript.delta", "Hi");
        assert.equal(await result, "Hi");
        socket.receive("session.closed");
    }
});

test("streams stereo PCM before transcript completion, interpolating across chunks", async () => {
    const audio = [];
    const { socket, result } = start(500, chunk => audio.push(...new Int16Array(chunk.buffer, chunk.byteOffset, chunk.length / 2)));
    socket.receive("session.output_transcript.delta", "Hi");
    socket.receive("session.output_audio.delta", "ZAA=");
    socket.receive("session.output_audio.delta", "LAE=");
    // The streaming filter delays the second sample while retaining the first.
    assert.deepEqual(audio, Array(8).fill(100));
    socket.receive("session.output_transcript.delta", " there!");
    assert.equal(await result, "Hi there!");
    assert.equal(socket.sent.at(-1).type, "session.close");
    socket.receive("session.closed");
});
test("continuous audio after speech does not delay transcript completion", async () => {
    const { socket, result } = start(250);
    socket.receive("session.output_transcript.delta", "Four.");
    const frames = setInterval(() => socket.receive("session.output_audio.delta", "AAAA"), 1);
    try {
        assert.equal(await result, "Four.");
    } finally {
        clearInterval(frames);
        socket.receive("session.closed");
    }
});
test("API rejection allows fallback", async () => {
    const { socket, result } = start();
    socket.receive("error");
    await assert.rejects(result, /API error/);
    socket.receive("session.closed");
});
test("disconnect rejects incomplete output", async () => {
    const { socket, result } = start();
    socket.receive("session.output_transcript.delta", "partial");
    socket.close();
    await assert.rejects(result, /disconnected/);
});
test("leaving voice cancels the turn", async () => {
    const { control, socket, result } = start();
    control.abort();
    await assert.rejects(result, /stopped/);
    socket.receive("session.closed");
});
test("missing transcript times out", async () => {
    const { socket, result } = start(10);
    await assert.rejects(result, /no transcript/);
    socket.receive("session.closed");
});

test('live voice shares instructions and tools and waits for delegated work before finishing', async () => {
    const tools = [{ type: 'function', name: 'lookup', parameters: { type: 'object', properties: {} } }];
    let release, called = 0;
    const { socket, result } = start(1000, undefined, 'high', {
        instructions: 'Shared chat prompt', tools,
        executeTool: async (name, args) => {
            called++;
            assert.equal(name, 'lookup');
            assert.deepEqual(args, { id: 7 });
            await new Promise(resolve => { release = resolve; });
            return 'Found it';
        },
    });
    const session = socket.sent[0].session;
    assert.ok(session.instructions.startsWith('Shared chat prompt'));
    assert.equal(session.delegation.responses.instructions, 'Shared chat prompt');
    assert.deepEqual(session.delegation.responses.tools, tools);
    const event = data => socket.emit('message', JSON.stringify({ type: 'response.event', delegation_id: 'd1', event: data }));
    event({ type: 'response.created', response: { id: 'r1' } });
    socket.receive('session.output_transcript.delta', 'Checking. ');
    const call = { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c1', name: 'lookup', arguments: '{"id":7}' } };
    event(call);
    event(call);
    event({ type: 'response.completed', response: { id: 'r1', output: [] } });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(called, 1);
    assert.ok(!socket.sent.some(e => e.type === 'session.close'));
    release();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(socket.sent.filter(e => e.type === 'response.item.create'), [{ type: 'response.item.create', item: { type: 'function_call_output', call_id: 'c1', output: 'Found it' } }]);
    assert.equal(socket.sent.at(-1).type, 'response.create');
    event({ type: 'response.created', response: { id: 'r2' } });
    event({ type: 'response.completed', response: { id: 'r2', output: [] } });
    socket.receive('session.output_transcript.delta', 'Found it.');
    assert.equal(await result, 'Checking. Found it.');
    socket.receive('session.closed');
});
