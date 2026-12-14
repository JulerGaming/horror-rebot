const WebSocket = require("ws");
const { createHash } = require("node:crypto");

// Convert 24 kHz mono PCM16 to Discord's 48 kHz stereo raw stream.
function discordAudio() {
    let previous;
    return bytes => {
        if (bytes.length % 2) throw new Error("Invalid Live PCM frame");
        const stereo = Buffer.allocUnsafe(bytes.length * 4);
        for (let i = 0; i < bytes.length; i += 2) {
            const sample = bytes.readInt16LE(i);
            const mid = ((previous ?? sample) + sample) >> 1;
            stereo.writeInt16LE(mid, i * 4);
            stereo.writeInt16LE(mid, i * 4 + 2);
            stereo.writeInt16LE(sample, i * 4 + 4);
            stereo.writeInt16LE(sample, i * 4 + 6);
            previous = sample;
        }
        return stereo;
    };
}

function liveReply(userId, query, signal, { Socket = WebSocket, gap = 1800, timeout = 45000, history = [], onAudio } = {}) {
    return new Promise((resolve, reject) => {
        signal?.throwIfAborted();
        const socket = new Socket("wss://api.openai.com/v1/live/sessions", {
            headers: {
                Authorization: "Bearer " + process.env.OPENAI_API_KEY,
                "OpenAI-Safety-Identifier": createHash("sha256").update(userId).digest("hex"),
            },
            handshakeTimeout: 8000,
        });
        let started = false, finished = false, transcript = "";
        const convert = discordAudio();
        let silence, quiet, shutdown;
        const deadline = setTimeout(() => finish(new Error(started
            ? (transcript.trim() ? "Live transcript did not settle" : "Live returned no transcript")
            : "Live session did not start")), timeout);
        const send = event => socket.send(JSON.stringify(event));
        const abort = () => finish(new Error("Voice session stopped"));
        signal?.addEventListener("abort", abort, { once: true });

        function finish(error) {
            if (finished) return;
            finished = true;
            clearTimeout(deadline);
            clearTimeout(quiet);
            clearInterval(silence);
            signal?.removeEventListener("abort", abort);
            if (error) reject(error);
            else resolve(transcript.trim());
            if (socket.readyState === WebSocket.OPEN && started) {
                send({ type: "session.close" });
                shutdown = setTimeout(() => socket.terminate(), 15000);
            } else if (socket.readyState < WebSocket.CLOSING) socket.terminate();
        }

        socket.on("open", () => send({
            type: "session.start",
            session: {
                model: "gpt-live-1.1",
                instructions: "You are Bismuth Assistant in Discord. Speak naturally with lively intonation and playful humor when appropriate. Match the caller's energy and language. Keep answers short. Do not claim to have performed Discord actions.",
                audio: { format: { type: "audio/pcm", rate: 44100 }, output: { voice: "cedar" } },
                delegation: { type: "responses", responses: { model: "gpt-6-astra" } },
            },
        }));
        socket.on("error", finish);
        socket.on("close", () => {
            clearTimeout(shutdown);
            finish(new Error("Live disconnected"));
        });
        socket.on("message", data => {
            try {
                const event = JSON.parse(data.toString());
                if (event.type === "session.closed") {
                    clearTimeout(shutdown);
                    socket.close();
                    return finish(transcript.trim() ? null : new Error("Empty Live reply"));
                }
                if (finished) return;
                if (event.type === "error") return finish(new Error(event.error?.code || "Live API error"));
                if (event.type === "session.started" && !started) {
                    started = true;
                    // Maintain the audio clock without sending background conversations.
                    const frame = { type: "session.input_audio.append", audio: Buffer.alloc(1920).toString("base64") };
                    silence = setInterval(() => {
                        if (socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 96000) send(frame);
                    }, 40);
                    send({
                        type: "session.thinking.append", delegation_id: null,
                        content: "Previous conversation: " + JSON.stringify(history) +
                            ". The caller said " + JSON.stringify(query) + ". Reply aloud now.",
                    });
                }
                if (started && event.type === "session.output_audio.delta" && event.delta) {
                    onAudio?.(convert(Buffer.from(event.delta, "base64")));
                    return;
                }
                // Silent audio frames continue indefinitely. Only text resets the timer.
                if (!started || event.type !== "session.output_transcript.delta" || !event.delta) return;
                transcript += event.delta;
                if (transcript.trim()) {
                    clearTimeout(quiet);
                    quiet = setTimeout(() => finish(), gap);
                }
            } catch (error) { finish(error); }
        });
    });
}

function discordPlayback(connection, signal, voice = require("@discordjs/voice")) {
    const { PassThrough } = require("node:stream");
    let stream, player, subscription, failed = false, spoken = false;
    function cleanup() {
        signal.removeEventListener("abort", stop);
        subscription?.unsubscribe();
        subscription = null;
    }
    function stop() {
        cleanup();
        player?.stop(true);
        stream?.destroy();
    }
    function write(pcm) {
        if (failed || signal.aborted) return;
        if (!spoken) {
            // Do not displace the current Discord player for idle Live frames.
            let audible = false;
            for (let i = 0; i < pcm.length; i += 2) {
                if (Math.abs(pcm.readInt16LE(i)) > 100) { audible = true; break; }
            }
            if (!audible) return;
            stream = new PassThrough();
            player = voice.createAudioPlayer();
            player.on("error", error => {
                failed = true;
                console.warn("[VoiceChat] Live playback failed:", error.message);
                stop();
            });
            player.once(voice.AudioPlayerStatus.Idle, cleanup);
            signal.addEventListener("abort", stop, { once: true });
            const resource = voice.createAudioResource(stream, { inputType: voice.StreamType.Raw });
            subscription = connection.subscribe(player);
            if (!subscription) throw new Error("Discord voice unavailable");
            player.play(resource);
            spoken = true;
        }
        stream.write(pcm);
    }
    return { write, stop, end: () => stream?.end(), get spoken() { return spoken && !failed; } };
}

module.exports = { liveReply, discordPlayback, discordAudio };
