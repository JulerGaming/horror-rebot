const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { liveReply } = require("../live-voice");

function start(timeout = 500, onAudio, reasoningEffort) {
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
    const result = liveReply("123", "hello", control.signal, { Socket, gap: 5, timeout, onAudio, reasoningEffort });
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
