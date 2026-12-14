const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const { startCall, downsample } = require("../live-call");

test("downmixes both stereo frames to mono", () => {
    assert.equal(downsample(Buffer.from([0,0,100,0,200,0,100,0])).readInt16LE(), 100);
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
        Socket, everyone, userId: "caller", onReady() {}, onEnd() { ended++; },
        playback(_, signal) {
            signal.addEventListener("abort", () => { aborted = true; });
            return { write: pcm => outputs.push(pcm) };
        },
    });
    try {
        socket.emit("open");
        socket.receive("session.started");
        call.push("other", Buffer.alloc(7680, 3));
        assert.deepEqual(Buffer.from((await once(socket, "sent"))[0].audio, "base64"), Buffer.alloc(1920, everyone ? 3 : 0));
        call.push("caller", Buffer.alloc(7680, 1));
        call.push("other", Buffer.alloc(15360, 2));
        const [frame] = await once(socket, "sent");
        assert.equal(frame.type, "session.input_audio.append");
        assert.deepEqual(Buffer.from(frame.audio, "base64"), Buffer.alloc(1920, everyone ? 3 : 1));
        call.dropSpeaker("other");
        assert.deepEqual(Buffer.from((await once(socket, "sent"))[0].audio, "base64"), Buffer.alloc(1920));
        socket.receive("session.output_audio.delta", "ZAA=");
        assert.equal(outputs[0].length, 8);
    } finally {
        call.close();
        socket.receive("session.closed");
    }
    assert.equal(ended, 1);
    assert.ok(aborted);
});
