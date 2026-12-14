const WebSocket = require("ws");
const { createHash } = require("node:crypto");

// One isolated Live turn. Discord playback always uses the shared Fish Audio path.
function liveReply(userId, query, signal, { Socket = WebSocket, gap = 1800, timeout = 45000, history = [] } = {}) {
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
                instructions: "You are Bismuth Assistant in Discord. Answer in one or two short sentences in the caller's language. Do not claim to have performed Discord actions.",
                audio: { format: { type: "audio/pcm", rate: 24000 } },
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
                // Live continues sending audio frames during silence. Only new
                // transcript text should delay handing the reply to Fish Audio.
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

module.exports = { liveReply };
