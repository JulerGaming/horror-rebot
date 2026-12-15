const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const { startCall } = require("../live-call");
const { microphoneAudio, discordAudio } = require("../live-pcm");

test("downmixes both stereo frames to mono", () => {
    assert.equal(microphoneAudio()(Buffer.from([0,0,100,0,200,0,100,0])).readInt16LE(), 100);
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
