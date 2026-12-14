const WebSocket = require("ws");
const { PassThrough } = require("node:stream");
const { createHash } = require("node:crypto");

// Discord raw audio is 48 kHz stereo. Live sends 24 kHz mono PCM16LE.
function discordPcm(bytes) {
    if (bytes.length % 2) throw new Error("Incomplete PCM sample");
    const out = Buffer.allocUnsafe(bytes.length * 4);
    for (let i = 0; i < bytes.length; i += 2) {
        const sample = bytes.readInt16LE(i);
        out.fill(bytes.subarray(i, i + 2), i * 4, i * 4 + 8);
    }
    return out;
}

function createLiveVoice(connection, { Socket = WebSocket, voice = require("@discordjs/voice") } = {}) {
    let current;
    function stop() {
        current?.close();
    }

    function ask(userId, query, fallback) {
        if (current?.userId !== userId) stop();
        if (current) return current.enqueue(query, fallback);

        const socket = new Socket("wss://api.openai.com/v1/live/sessions", {
            headers: {
                Authorization: "Bearer " + process.env.OPENAI_API_KEY,
                "OpenAI-Safety-Identifier": createHash("sha256").update(userId).digest("hex"),
            },
            handshakeTimeout: 8000,
        });
        const player = voice.createAudioPlayer();
        const queue = [];
        let ready = false, closing = false, stream, subscription, silence, drain, deadline, shutdown;
        const send = event => socket.send(JSON.stringify(event));
        const session = current = { userId, close, enqueue };

        function close() {
            if (closing) return;
            closing = true;
            if (current === session) current = undefined;
            clearInterval(silence);
            clearTimeout(drain);
            clearTimeout(deadline);
            stream?.end();
            player.stop(true);
            subscription?.unsubscribe();
            if (socket.readyState === WebSocket.OPEN && ready) {
                send({ type: "session.close" });
                shutdown = setTimeout(() => socket.terminate(), 15000);
            } else if (socket.readyState < WebSocket.CLOSING) socket.terminate();
        }
        function fail(reason) {
            if (closing) return;
            console.warn("[VoiceChat] GPT-Live:", reason);
            close();
            // Only retry requests that have not produced speech.
            for (const turn of queue.splice(0)) turn.fallback();
        }
        function enqueue(text, retry) {
            queue.push({ text, fallback: retry });
            if (queue.length === 1 && ready) dispatch();
        }
        function dispatch() {
            clearTimeout(deadline);
            deadline = setTimeout(() => fail("No audio received"), 20000);
            send({
                type: "session.thinking.append", delegation_id: null,
                content: "The caller said " + JSON.stringify(queue[0].text) + ". Reply aloud now.",
            });
        }
        enqueue(query, fallback);
        deadline = setTimeout(() => fail("Startup timeout"), 12000);
        player.on("error", error => fail(error.message));
        player.on(voice.AudioPlayerStatus.Idle, () => {
            if (closing || stream) return;
            if (queue.length) dispatch();
        });
        socket.on("open", () => send({
            type: "session.start",
            session: {
                model: "gpt-live-1.1",
                instructions: "You are Bismuth Assistant in Discord. Answer briefly in the caller's language. Only speak when asked. You cannot perform Discord actions.",
                audio: { format: { type: "audio/pcm", rate: 24000 }, output: { voice: "marin" } },
                delegation: { type: "responses", responses: { model: "gpt-6-astra" } },
            },
        }));
        socket.on("error", error => fail(error.message));
        socket.on("close", () => {
            clearTimeout(shutdown);
            fail("Connection closed");
        });
        socket.on("message", data => {
            try {
                const event = JSON.parse(data.toString());
                if (event.type === "session.closed") {
                    clearTimeout(shutdown);
                    socket.close();
                    return fail("Session ended");
                }
                if (closing) return;
                if (event.type === "error") return fail(event.error?.code || "API error");
                if (event.type === "session.started" && !ready) {
                    ready = true;
                    // Keep the audio clock running without forwarding ambient Discord speech.
                    const frame = { type: "session.input_audio.append", audio: Buffer.alloc(1920).toString("base64") };
                    silence = setInterval(() => {
                        if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 96000) send(frame);
                    }, 40);
                    dispatch();
                }
                if (!ready || event.type !== "session.output_audio.delta" || !event.delta) return;
                const pcm = discordPcm(Buffer.from(event.delta, "base64"));
                if (!pcm.length) return;
                if (!stream) {
                    stream = new PassThrough();
                    const resource = voice.createAudioResource(stream, { inputType: voice.StreamType.Raw });
                    subscription = connection.subscribe(player);
                    if (!subscription) return fail("Discord connection unavailable");
                    player.play(resource);
                    queue.shift();
                }
                stream.write(pcm);
                clearTimeout(deadline);
                deadline = setTimeout(close, 25000);
                // Live has no audio-done event. Flush after a gap and allow later bursts.
                clearTimeout(drain);
                drain = setTimeout(() => {
                    const finished = stream;
                    stream = undefined;
                    finished.end();
                }, 1200);
            } catch (error) { fail(error.message); }
        });
    }
    return { ask, stop };
}

module.exports = { createLiveVoice, discordPcm };
