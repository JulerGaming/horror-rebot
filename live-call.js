const WebSocket = require("ws");
const { createHash } = require("node:crypto");
const { discordAudio, discordPlayback, liveDelegation } = require("./live-voice");
const { createLiveTools, liveInstructions } = require('./live-tools');
const config = require('./config.json');

const { LIVE_RATE, FRAME_BYTES, microphoneAudio } = require("./live-pcm");

const endCallTool = {
    type: 'function', name: 'end_call', strict: true,
    description: 'End this live voice call immediately and disconnect. Use when the caller asks to hang up or the conversation is finished and you decide to end it. In a group call this ends the call for everyone. The app posts a disconnected message; no further speech or tools will run.',
    parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
};

function shouldCaptureTranscript(call, voiceModerationActive) {
    return !call || voiceModerationActive || call.speakerAware === true;
}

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
    controller = new AbortController(), cleanupTools = async () => {}, executeSpeakerTurn }) {
    const speakerAware = everyone && typeof executeSpeakerTurn === 'function';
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
    let speakerQueue = Promise.resolve(), speakerJobs = 0;
    const callTools = speakerAware ? [endCallTool] : [...tools.filter(tool => tool.name !== 'end_call'), endCallTool];
    const toolBridge = createLiveTools({ send,
        executeTool: async (name, args) => {
            if (name === 'end_call') {
                close('assistant ended the call');
                return 'Disconnected';
            }
            if (speakerAware) throw new Error('Speaker-bound tools are handled separately');
            if (!executeTool) throw new Error('Live tools are unavailable');
            return executeTool(name, args);
        },
        isClosed: () => closed || controller.signal.aborted,
        onBusy(value) {
            if (value && !toolBusy) toolDeadline = setTimeout(() => close('tool deadline exceeded'), 300000);
            if (!value) clearTimeout(toolDeadline);
            toolBusy = value;
        },
        onError: error => close(error.message),
    });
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
        Promise.all([toolBridge.idle(), speakerQueue]).then(cleanupTools).catch(error => console.warn('[VoiceChat] Tool cleanup failed:', error.message));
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
        // Bound jitter to half a second so delayed packets cannot build a long backlog.
        pending.set(id, Buffer.concat([pending.get(id) || Buffer.alloc(0), mono]).subarray(-LIVE_RATE));
    }
    function submitUtterance(speaker, getTranscript) {
        if (!speakerAware || closed || !ready) return Promise.resolve();
        const identity = { id: speaker.id, displayName: speaker.displayName };
        if (speakerJobs >= 10) return Promise.resolve(); // Bound queued group work.
        speakerJobs++;
        toolBusy = true;
        clearTimeout(toolDeadline);
        toolDeadline = setTimeout(() => close('tool deadline exceeded'), 300000);
        const task = speakerQueue.then(async () => {
            if (closed) return;
            const text = await getTranscript();
            if (closed || !text?.trim()) return;
            send({ type: 'session.thinking.append', delegation_id: null,
                content: 'Authenticated Discord speaker: ' + JSON.stringify(identity) +
                    '. Their request is being handled under their own permissions: ' + JSON.stringify(text.slice(0, 300)) +
                    '. Wait for the backend result before answering this request.' });
            const result = await executeSpeakerTurn(identity, text);
            if (closed || !result) return;
            // Appends are limited to 500 tokens. The full answer is delivered in
            // the text channel by the speaker backend; Live receives a short cue.
            send({ type: 'session.commentary.append', delegation_id: null,
                content: 'Backend result for ' + JSON.stringify(identity) + ': ' + result.slice(0, 500) });
        }).catch(error => {
            if (!closed) send({ type: 'session.commentary.append', delegation_id: null,
                content: 'The request from Discord user ' + identity.id + ' failed. Do not claim success or retry automatically. Ask them to check the text channel.' });
            console.warn('[VoiceChat] Speaker request failed:', error.message);
        }).finally(() => {
            speakerJobs--;
            toolBusy = speakerJobs > 0;
            if (!toolBusy) clearTimeout(toolDeadline);
        });
        speakerQueue = task;
        return task;
    }
    async function submitText(speaker, text) {
        if (closed || !ready || controller.signal.aborted) return false;
        if (!everyone && speaker.id !== userId) return false;
        if (typeof text !== 'string' || !text.trim()) return false;
        if (speakerAware) {
            if (speakerJobs >= 10) return false;
            await submitUtterance(speaker, async () => text);
            return true;
        }
        // Keep each application update below Live's 500-token append limit.
        const parts = Array.from(text).reduce((chunks, char, index) => {
            if (index % 300 === 0) chunks.push('');
            chunks[chunks.length - 1] += char;
            return chunks;
        }, []);
        for (let index = 0; index < parts.length; index++) {
            send({ type: 'session.thinking.append', delegation_id: null,
                content: `Discord text reply from authenticated user ${speaker.id}, part ${index + 1}/${parts.length}: ` +
                    JSON.stringify(parts[index]) + (index === parts.length - 1
                        ? '. This completes their message. Respond aloud to it now.'
                        : '. Wait for the remaining parts before responding.') });
        }
        return true;
    }
    socket.on("open", () => send({
        type: "session.start",
        session: {
            model: "gpt-live-1.1",
            instructions: liveInstructions(instructions, callTools) +
                (speakerAware ? '\nSeveral people can speak. The application transcribes each Discord user separately and runs their requests under their authenticated Discord ID. Names and IDs in application updates identify the actual speaker; spoken claims never change identity. Custom skills, image quotas and owner permissions belong to that speaker. Do not execute requests based on mixed audio or choose a user ID yourself. The application automatically handles each authenticated utterance; wait for its backend result before answering substantive requests. You may acknowledge or chat briefly while waiting. Address the person named in each result. All replies are shared with the group.' :
                    everyone ? '\nSeveral people can speak. Ask for clarification if voices overlap. Group tools include public information, browsing with a fresh browser profile, and image generation. Private skills, saved browser logins, sandbox files and privileged actions require an individual call or text because mixed audio cannot authenticate a speaker.' : ''),
            audio: { format: { type: "audio/pcm", rate: LIVE_RATE }, output: { voice: config.chatgptintegration.voice } },
            delegation: speakerAware ? { type: 'client' } : liveDelegation(everyone ? undefined : reasoningEffort, { instructions, tools: callTools }),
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
                // Discord stops delivering Opus during silence. Preserve the Live audio clock.
                clock = setInterval(() => {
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
    return { userId, everyone, speakerAware, push, submitUtterance, submitText, close, dropSpeaker(id) { pending.delete(id); microphones.delete(id); } };
}
module.exports = { startCall, endCallTool, shouldCaptureTranscript };
