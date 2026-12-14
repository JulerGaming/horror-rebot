const WebSocket = require("ws");
const { createHash } = require("node:crypto");
const { discordAudio, discordPlayback } = require("./live-voice");

// Average a pair of stereo frames into one 24 kHz mono PCM16 sample.
function downsample(pcm) {
    const mono = Buffer.allocUnsafe(Math.floor(pcm.length / 8) * 2);
    for (let i = 0; i < mono.length; i += 2) {
        const j = i * 4;
        mono.writeInt16LE((pcm.readInt16LE(j) + pcm.readInt16LE(j + 2)
            + pcm.readInt16LE(j + 4) + pcm.readInt16LE(j + 6)) >> 2, i);
    }
    return mono;
}

// Consume the same 40 ms from each speaker, preserving overlapping speech.
function mixFrame(pending) {
    const sums = new Int32Array(960);
    const frame = Buffer.alloc(1920);
    for (const [id, bytes] of pending) {
        const length = Math.min(bytes.length, frame.length);
        for (let i = 0; i < length; i += 2) sums[i / 2] += bytes.readInt16LE(i);
        if (bytes.length <= frame.length) pending.delete(id);
        else pending.set(id, bytes.subarray(frame.length));
    }
    let peak = 32767;
    for (const sample of sums) peak = Math.max(peak, Math.abs(sample));
    const gain = 32767 / peak;
    for (let i = 0; i < sums.length; i++) frame.writeInt16LE(Math.round(sums[i] * gain), i * 2);
    return frame;
}

function startCall({ userId, everyone = false, connection, onReady, onEnd, Socket = WebSocket, playback = discordPlayback }) {
    const socket = new Socket("wss://api.openai.com/v1/live/sessions", {
        headers: {
            Authorization: "Bearer " + process.env.OPENAI_API_KEY,
            "OpenAI-Safety-Identifier": createHash("sha256").update(userId).digest("hex"),
        },
        handshakeTimeout: 8000,
    });
    const controller = new AbortController();
    const output = playback(connection, controller.signal);
    const convert = discordAudio();
    const send = event => socket.send(JSON.stringify(event));
    const pending = new Map();
    let ready = false, closed = false, clock, shutdown;
    let lastSpeech = Date.now();
    const startup = setTimeout(() => close("startup timeout"), 12000);
    function close(reason = "ended") {
        if (closed) return;
        closed = true;
        clearTimeout(startup);
        clearInterval(clock);
        pending.clear();
        controller.abort();
        if (ready && socket.readyState === WebSocket.OPEN) {
            send({ type: "session.close" });
            shutdown = setTimeout(() => socket.terminate(), 5000);
        } else if (socket.readyState < WebSocket.CLOSING) socket.terminate();
        onEnd(reason);
    }
    function push(id, pcm) {
        if (closed || !ready || (!everyone && id !== userId)) return;
        const mono = downsample(pcm);
        for (let i = 0; i < mono.length; i += 2) {
            if (Math.abs(mono.readInt16LE(i)) > 250) { lastSpeech = Date.now(); break; }
        }
        // Bound jitter to half a second so delayed packets cannot build a long backlog.
        pending.set(id, Buffer.concat([pending.get(id) || Buffer.alloc(0), mono]).subarray(-24000));
    }
    socket.on("open", () => send({
        type: "session.start",
        session: {
            model: "gpt-live-1.1",
            instructions: "You are Bismuth Assistant in a live Discord voice call. Talk naturally, match the caller's language and energy, and keep turns brief. Listen when interrupted. You cannot perform Discord actions." +
                (everyone ? " Several people can speak. Give them room to finish and ask for clarification if voices overlap." : ""),
            audio: { format: { type: "audio/pcm", rate: 24000 }, output: { voice: "cedar" } },
            delegation: { type: "responses", responses: { model: "gpt-6-astra" } },
        },
    }));
    socket.on("message", data => {
        try {
            const event = JSON.parse(data.toString());
            if (event.type === "session.closed") {
                clearTimeout(shutdown);
                socket.close();
                return close("session ended");
            }
            if (closed) return;
            if (event.type === "error") return close(event.error?.code || "API error");
            if (event.type === "session.started" && !ready) {
                ready = true;
                clearTimeout(startup);
                lastSpeech = Date.now();
                // Discord stops delivering Opus during silence. Preserve the Live audio clock.
                clock = setInterval(() => {
                    if (Date.now() - lastSpeech > 90000) return close("90 seconds of inactivity");
                    if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 96000) return close("connection stalled");
                    const frame = mixFrame(pending);
                    send({ type: "session.input_audio.append", audio: frame.toString("base64") });
                }, 40);
                onReady();
            }
            if (ready && event.type === "session.output_audio.delta" && event.delta) {
                output.write(convert(Buffer.from(event.delta, "base64")));
            }
        } catch (error) { close(error.message); }
    });
    socket.on("error", () => close("connection error"));
    socket.on("close", () => {
        clearTimeout(shutdown);
        close("disconnected");
    });
    return { userId, everyone, push, close, dropSpeaker: id => pending.delete(id) };
}
module.exports = { startCall, downsample };
