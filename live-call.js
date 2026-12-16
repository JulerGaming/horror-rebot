const WebSocket = require("ws");
const { createHash } = require("node:crypto");
const { discordAudio, discordPlayback, liveDelegation } = require("./live-voice");
const { createLiveTools, liveInstructions } = require('./live-tools');

const { LIVE_RATE, FRAME_BYTES, microphoneAudio } = require("./live-pcm");

const endCallTool = {
    type: 'function', name: 'end_call', strict: true,
    description: 'End this live voice call immediately and disconnect. Use when the caller asks to hang up or the conversation is finished and you decide to end it. In a group call this ends the call for everyone. The app posts a disconnected message; no further speech or tools will run.',
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
};

// Consume the same 40 ms from each speaker, preserving overlapping speech.
function mixFrame(pending) {
    const sums = new Int32Array(960);
    const frame = Buffer.alloc(FRAME_BYTES);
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

function startCall({ userId, everyone = false, reasoningEffort, connection, onReady, onEnd, Socket = WebSocket, playback = discordPlayback,
    instructions = 'You are Bismuth Assistant in a live Discord voice call.', tools = [], executeTool,
    controller = new AbortController(), cleanupTools = async () => {} }) {
    const socket = new Socket("wss://api.openai.com/v1/live/sessions", {
        headers: {
            Authorization: "Bearer " + process.env.OPENAI_API_KEY,
            "OpenAI-Safety-Identifier": createHash("sha256").update(userId).digest("hex"),
        },
        handshakeTimeout: 8000,
    });
    const output = playback(connection, controller.signal);
    const convert = discordAudio();
    const send = event => socket.send(JSON.stringify(event));
    const pending = new Map();
    const microphones = new Map();
    let ready = false, closed = false, clock, shutdown;
    let toolBusy = false, toolDeadline;
    const callTools = [...tools.filter(tool => tool.name !== 'end_call'), endCallTool];
    const toolBridge = createLiveTools({ send,
        executeTool: async (name, args) => {
            if (name === 'end_call') {
                close('assistant ended the call');
                return 'Disconnected';
            }
            if (!executeTool) throw new Error('Live tools are unavailable');
            return executeTool(name, args);
        },
        isClosed: () => closed || controller.signal.aborted,
        onBusy(value) {
            if (value && !toolBusy) toolDeadline = setTimeout(() => close('tool deadline exceeded'), 300000);
            if (!value) clearTimeout(toolDeadline);
            toolBusy = value;
            lastSpeech = Date.now();
        },
        onError: error => close(error.message),
    });
    let lastSpeech = Date.now();
    const startup = setTimeout(() => close("startup timeout"), 12000);
    function close(reason = "ended") {
        if (closed) return;
        closed = true;
        clearTimeout(startup);
        clearInterval(clock);
        clearTimeout(toolDeadline);
        pending.clear();
        microphones.clear();
        controller.abort();
        toolBridge.idle().then(cleanupTools).catch(error => console.warn('[VoiceChat] Tool cleanup failed:', error.message));
        if (ready && socket.readyState === WebSocket.OPEN) {
            send({ type: "session.close" });
            shutdown = setTimeout(() => socket.terminate(), 5000);
        } else if (socket.readyState < WebSocket.CLOSING) socket.terminate();
        onEnd(reason);
    }
    function push(id, pcm) {
        if (closed || !ready || (!everyone && id !== userId)) return;
        if (!microphones.has(id)) microphones.set(id, microphoneAudio());
        const mono = microphones.get(id)(pcm);
        for (let i = 0; i < mono.length; i += 2) {
            if (Math.abs(mono.readInt16LE(i)) > 250) { lastSpeech = Date.now(); break; }
        }
        // Bound jitter to half a second so delayed packets cannot build a long backlog.
        pending.set(id, Buffer.concat([pending.get(id) || Buffer.alloc(0), mono]).subarray(-LIVE_RATE));
    }
    socket.on("open", () => send({
        type: "session.start",
        session: {
            model: "gpt-live-1.1",
            instructions: liveInstructions(instructions, callTools) +
                (everyone ? '\nSeveral people can speak. Ask for clarification if voices overlap. Group tools include public information, browsing with a fresh browser profile, and image generation. Private skills, saved browser logins, sandbox files and privileged actions require an individual call or text because mixed audio cannot authenticate a speaker.' : ''),
            audio: { format: { type: "audio/pcm", rate: LIVE_RATE }, output: { voice: "cedar" } },
            delegation: liveDelegation(everyone ? undefined : reasoningEffort, { instructions, tools: callTools }),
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
            toolBridge.handle(event);
            if (event.type === "session.started" && !ready) {
                ready = true;
                clearTimeout(startup);
                lastSpeech = Date.now();
                // Discord stops delivering Opus during silence. Preserve the Live audio clock.
                clock = setInterval(() => {
                    if (!toolBusy && Date.now() - lastSpeech > 90000) return close("90 seconds of inactivity");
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
    return { userId, everyone, push, close, dropSpeaker(id) { pending.delete(id); microphones.delete(id); } };
}
module.exports = { startCall };
