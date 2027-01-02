const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const { startCall, shouldCaptureTranscript } = require("../live-call");
const { microphoneAudio, discordAudio } = require("../live-pcm");

test("downmixes both stereo frames to mono", () => {
    assert.equal(microphoneAudio()(Buffer.from([0,0,100,0,200,0,100,0])).readInt16LE(), 100);
});

test("transcribes group-call speakers without changing ordinary live-call capture", () => {
    assert.equal(shouldCaptureTranscript({ everyone: true, speakerAware: true }, false), true);
    assert.equal(shouldCaptureTranscript({ everyone: true, speakerAware: false }, false), false);
    assert.equal(shouldCaptureTranscript({ everyone: false, speakerAware: false }, true), true);
    assert.equal(shouldCaptureTranscript(null, false), true);
});

for (const everyone of [false, true]) test(`end_call closes ${everyone ? 'group' : 'individual'} calls once and cancels queued tools`, async () => {
    let socket, aborted = false, cleaned = 0, executed = 0;
    const ended = [];
    class Socket extends EventEmitter {
        constructor() { super(); socket = this; this.readyState = 1; this.sent = []; }
        send(data) { this.sent.push(JSON.parse(data)); }
        close() { this.readyState = 3; this.emit('close'); }
    }
    const call = startCall({
        Socket, everyone, userId: 'caller', onReady() {}, onEnd: reason => ended.push(reason),
        tools: [{ type: 'function', name: 'package' }],
        executeTool: async () => { executed++; return 'done'; },
        cleanupTools: async () => { cleaned++; },
        playback(_, signal) {
            signal.addEventListener('abort', () => { aborted = true; });
            return { write() {} };
        },
    });
    socket.emit('open');
    const session = socket.sent[0].session;
    assert.equal(session.delegation.responses.tools.filter(tool => tool.name === 'end_call').length, 1);
    assert.match(session.instructions, /end_call/);
    const receive = event => socket.emit('message', JSON.stringify(event));
    receive({ type: 'session.started' });
    const delegated = event => receive({ type: 'response.event', delegation_id: 'd', event });
    delegated({ type: 'response.created', response: { id: 'r' } });
    for (const [call_id, name] of [['end', 'end_call'], ['later', 'package']]) {
        delegated({ type: 'response.output_item.done', item: { type: 'function_call', call_id, name, arguments: '{}' } });
    }
    delegated({ type: 'response.completed', response: { id: 'r', output: [] } });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(ended, ['assistant ended the call']);
    assert.ok(aborted);
    assert.equal(cleaned, 1);
    assert.equal(executed, 0);
    assert.equal(socket.sent.filter(event => event.type === 'session.close').length, 1);
    assert.ok(!socket.sent.some(event => event.type === 'response.create'));
    receive({ type: 'session.closed' });
    call.close();
    assert.equal(ended.length, 1);
});

test("48 kHz round trip preserves speech and rejects aliasing across packet boundaries", () => {
    for (const hz of [1000, 10000, 16000]) {
        const input = Buffer.alloc(7680);
        for (let i = 0; i < 1920; i++) {
            const sample = Math.round(12000 * Math.sin(2 * Math.PI * hz * i / 48000));
            input.writeInt16LE(sample, i * 4);
            input.writeInt16LE(sample, i * 4 + 2);
        }
        const mic = microphoneAudio(), out = discordAudio();
        const halves = [input.subarray(0, 3840), input.subarray(3840)];
        const result = Buffer.concat(halves.map(chunk => out(mic(chunk))));
        assert.deepEqual(result, discordAudio()(microphoneAudio()(input)));
        assert.equal(result.length, input.length);
        let peak = 0;
        for (let i = 1024; i < result.length; i += 4) peak = Math.max(peak, Math.abs(result.readInt16LE(i)));
        assert.ok(hz > 12000 ? peak < 12 : peak > 11900, hz + " Hz peak " + peak);
    }
});

for (const everyone of [false, true]) test(everyone ? "group call mixes simultaneous speakers and drops departed speakers" : "caller-only call excludes other speakers", async () => {
    let socket, aborted = false, ended = 0;
    const outputs = [];
    class Socket extends EventEmitter {
        constructor() {
            super();
            socket = this;
            this.readyState = 1;
            this.bufferedAmount = 0;
        }
        send(data) { this.emit("sent", JSON.parse(data)); }
        receive(type, delta) { this.emit("message", JSON.stringify({ type, delta })); }
        close() { this.readyState = 3; this.emit("close"); }
    }
    const call = startCall({
        Socket, everyone, reasoningEffort: "high", userId: "caller", onReady() {}, onEnd() { ended++; },
        instructions: 'Shared chat instructions', tools: [{ type: 'function', name: 'package' }],
        executeTool: async (name, args) => {
            assert.equal(name, 'package');
            assert.deepEqual(args, {});
            return '{"name":"bot"}';
        },
        playback(_, signal) {
            signal.addEventListener("abort", () => { aborted = true; });
            return { write: pcm => outputs.push(pcm) };
        },
    });
    try {
        const startup = once(socket, "sent");
        socket.emit("open");
        const { session } = (await startup)[0];
        assert.equal(session.audio.format.rate, 24000);
        assert.ok(session.instructions.startsWith('Shared chat instructions'));
        assert.equal(session.delegation.responses.instructions, 'Shared chat instructions');
        assert.equal(session.delegation.responses.tools[0].name, 'package');
        assert.deepEqual(session.delegation.responses.reasoning, everyone ? undefined : { effort: "high" });
        socket.receive("session.started");
        const textUpdates = [];
        const captureText = event => { if (event.type === 'session.thinking.append') textUpdates.push(event); };
        socket.on('sent', captureText);
        assert.equal(await call.submitText({ id: 'caller' }, 'A text reply'), true);
        assert.ok(textUpdates[0].content.includes('A text reply'));
        assert.ok(textUpdates[0].content.includes('Respond aloud'));
        assert.equal(await call.submitText({ id: 'other' }, 'Other user'), everyone);
        socket.off('sent', captureText);
        call.push("other", Buffer.alloc(7680, 3));
        assert.deepEqual(Buffer.from((await once(socket, "sent"))[0].audio, "base64"), Buffer.alloc(1920, everyone ? 3 : 0));
        call.push("caller", Buffer.alloc(7680, 1));
        call.push("other", Buffer.alloc(15360, 2));
        const [frame] = await once(socket, "sent");
        assert.equal(frame.type, "session.input_audio.append");
        const mixed = Buffer.from(frame.audio, "base64");
        assert.equal(mixed.readInt16LE(0), (everyone ? 4 : 1) * 257);
        assert.deepEqual(mixed.subarray(64), Buffer.alloc(1920 - 64, everyone ? 3 : 1));
        call.dropSpeaker("other");
        assert.deepEqual(Buffer.from((await once(socket, "sent"))[0].audio, "base64"), Buffer.alloc(1920));
        socket.receive("session.output_audio.delta", "ZAA=");
        assert.equal(outputs[0].length, 8);
        const delegated = event => socket.emit('message', JSON.stringify({ type: 'response.event', delegation_id: 'd1', event }));
        delegated({ type: 'response.created', response: { id: 'r1' } });
        delegated({ type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c1', name: 'package', arguments: '{}' } });
        const toolResult = once(socket, 'sent');
        delegated({ type: 'response.completed', response: { id: 'r1', output: [] } });
        assert.deepEqual((await toolResult)[0], { type: 'response.item.create', item: { type: 'function_call_output', call_id: 'c1', output: '{"name":"bot"}' } });
    } finally {
        call.close();
        socket.receive("session.closed");
    }
    assert.equal(ended, 1);
    assert.ok(aborted);
});

test('speaker-aware group calls submit each transcript with its Discord identity', async () => {
    let socket;
    const turns = [];
    class Socket extends EventEmitter {
        constructor() { super(); socket = this; this.readyState = 1; this.bufferedAmount = 0; this.sent = []; }
        send(data) { this.sent.push(JSON.parse(data)); }
        close() { this.readyState = 3; this.emit('close'); }
    }
    const call = startCall({
        Socket, everyone: true, userId: 'caller', onReady() {}, onEnd() {},
        executeSpeakerTurn: async (speaker, text) => {
            turns.push({ speaker, text });
            return text === 'small talk' ? null : `Handled for ${speaker.id}`;
        },
        playback() { return { write() {} }; },
    });
    try {
        socket.emit('open');
        assert.deepEqual(socket.sent[0].session.delegation, { type: 'client' });
        socket.emit('message', JSON.stringify({ type: 'session.started' }));
        await call.submitUtterance({ id: 'owner', displayName: 'Owner' }, async () => 'Generate an image');
        await call.submitUtterance({ id: 'friend', displayName: 'Friend' }, async () => 'small talk');
        await call.submitText({ id: 'friend', displayName: 'Friend' }, 'Text reply');
        assert.deepEqual(turns, [
            { speaker: { id: 'owner', displayName: 'Owner' }, text: 'Generate an image' },
            { speaker: { id: 'friend', displayName: 'Friend' }, text: 'small talk' },
            { speaker: { id: 'friend', displayName: 'Friend' }, text: 'Text reply' },
        ]);
        assert.ok(socket.sent.some(event => event.type === 'session.commentary.append' && event.content.includes('Handled for owner')));
        assert.ok(!socket.sent.some(event => event.type === 'session.commentary.append' && event.content.includes('small talk')));
    } finally {
        call.close();
        socket.emit('message', JSON.stringify({ type: 'session.closed' }));
    }
});

test('speaker-aware calls can end through Live without running caller-bound tools', async () => {
    let socket, cleaned = 0, callerTools = 0;
    const ended = [];
    class Socket extends EventEmitter {
        constructor() { super(); socket = this; this.readyState = 1; this.bufferedAmount = 0; this.sent = []; }
        send(data) { this.sent.push(JSON.parse(data)); }
        close() { this.readyState = 3; this.emit('close'); }
    }
    const call = startCall({
        Socket, everyone: true, userId: 'caller', onReady() {}, onEnd: reason => ended.push(reason),
        tools: [{ type: 'function', name: 'package' }],
        executeTool: async () => { callerTools++; return 'not allowed'; },
        executeSpeakerTurn: async () => 'speaker turn',
        cleanupTools: async () => { cleaned++; },
        playback() { return { write() {} }; },
    });
    try {
        socket.emit('open');
        const session = socket.sent[0].session;
        assert.deepEqual(session.delegation, { type: 'client' });
        assert.match(session.instructions, /- end_call:/);
        assert.doesNotMatch(session.instructions, /- package:/);
        socket.emit('message', JSON.stringify({ type: 'session.started' }));
        const delegated = event => socket.emit('message', JSON.stringify({ type: 'response.event', delegation_id: 'd1', event }));
        delegated({ type: 'response.created', response: { id: 'r1' } });
        delegated({ type: 'response.output_item.done', item: { type: 'function_call', call_id: 'end', name: 'end_call', arguments: '{}' } });
        delegated({ type: 'response.completed', response: { id: 'r1', output: [] } });
        await new Promise(resolve => setImmediate(resolve));
        assert.deepEqual(ended, ['assistant ended the call']);
        assert.equal(callerTools, 0);
        assert.ok(socket.sent.some(event => event.type === 'session.close'));
        socket.emit('message', JSON.stringify({ type: 'session.closed' }));
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(cleaned, 1);
    } finally {
        call.close();
        if (socket.readyState < 3) socket.close();
    }
});

test('live calls stay connected through prolonged silence', async () => {
    let socket;
    const ended = [];
    class Socket extends EventEmitter {
        constructor() { super(); socket = this; this.readyState = 1; this.bufferedAmount = 0; this.sent = []; }
        send(data) { this.sent.push(JSON.parse(data)); }
        close() { this.readyState = 3; this.emit('close'); }
    }
    const call = startCall({
        Socket, everyone: false, userId: 'caller', onReady() {}, onEnd: reason => ended.push(reason),
        playback() { return { write() {} }; },
    });
    const originalNow = Date.now;
    try {
        socket.emit('open');
        socket.emit('message', JSON.stringify({ type: 'session.started' }));
        Date.now = () => originalNow() + 91000;
        await new Promise(resolve => setTimeout(resolve, 60));
        assert.deepEqual(ended, []);
        assert.ok(socket.sent.some(event => event.type === 'session.input_audio.append'));
    } finally {
        Date.now = originalNow;
        call.close();
        socket.emit('message', JSON.stringify({ type: 'session.closed' }));
    }
});
