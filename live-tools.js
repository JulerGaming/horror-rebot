// Responses delegation events arrive inside Live's response.event envelope.
function createLiveTools({ send, executeTool, onBusy = () => {}, onError, isClosed = () => false, maxCalls = 100 }) {
    const responses = new Map();
    const delegations = new Map();
    const seen = new Set();
    const active = new Set();
    let queue = Promise.resolve();
    let calls = 0;
    function handle(envelope) {
        if (envelope.type === 'session.delegation.created' && envelope.delegation?.target === 'responses') {
            active.add(envelope.delegation.id);
            onBusy(true);
            return;
        }
        if (envelope.type !== 'response.event') return;
        const event = envelope.event;
        if (!event) return;
        if (event.type === 'response.created') {
            active.add(envelope.delegation_id);
            const id = event.response.id;
            responses.set(id, []);
            delegations.set(envelope.delegation_id, id);
            onBusy(true);
        } else if (event.type === 'response.output_item.done' && event.item?.type === 'function_call') {
            const id = event.response_id || delegations.get(envelope.delegation_id);
            if (!id || !responses.has(id)) return onError(new Error('Live tool call has no response'));
            if (!seen.has(event.item.call_id)) {
                seen.add(event.item.call_id);
                responses.get(id).push(event.item);
            }
        } else if (['response.failed', 'response.incomplete', 'response.cancelled'].includes(event.type)) {
            onError(new Error(event.response?.error?.message || 'Live backend did not complete'));
        } else if (event.type === 'response.completed') {
            const id = event.response?.id || delegations.get(envelope.delegation_id);
            const pending = responses.get(id);
            if (!pending) return;
            responses.delete(id);
            if (!pending.length) {
                active.delete(envelope.delegation_id);
                onBusy(active.size > 0);
                return;
            }
            queue = queue.then(async () => {
                for (const item of pending) {
                    if (isClosed()) return;
                    if (++calls > maxCalls) throw new Error('Live tool call limit reached');
                    let output;
                    try {
                        const args = JSON.parse(item.arguments || '{}');
                        if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Tool arguments must be an object');
                        if (!executeTool) throw new Error('Live tools are unavailable');
                        output = await executeTool(item.name, args);
                    } catch (error) { output = JSON.stringify({ ok: false, error: error.message }); }
                    if (isClosed()) return;
                    send({ type: 'response.item.create', item: {
                        type: 'function_call_output', call_id: item.call_id,
                        output: output ?? '',
                        ...(item.caller ? { caller: item.caller } : {}),
                    } });
                }
                if (!isClosed()) send({ type: 'response.create' });
            }).catch(onError);
        }
    }
    return { handle, idle: () => queue };
}

function toolOutput(name, args, output) {
    if (output === undefined) return '';
    if (typeof output === 'string') return output;
    if (Array.isArray(output) && (name === 'generateImage' || (name === 'view_webpage' && args.action === 'screenshot'))) return output;
    return JSON.stringify(output);
}

function liveInstructions(instructions, tools = []) {
    const capabilities = tools.filter(tool => tool.type === 'function').map(tool =>
        `- ${tool.name}: ${(tool.description || tool.name).replace(/\s+/g, ' ').slice(0, 300)}`);
    return instructions + '\nSpeak naturally and keep spoken answers brief.\n' +
        'Backchannel policy: Acknowledge briefly without interrupting the caller.\n' +
        'Interruption policy: Listen when interrupted.\nDelegation policy:\nBackend tools available in this session:\n' +
        (capabilities.join('\n') || '- No application tools configured.') + '\n' +
        'Delegate to the backend when a request needs one of these capabilities. These are built-in tools, not saved custom skills; do not search custom skills to find them. ' +
        'For browsing, image creation, or video creation, delegate when view_webpage, generateImage, or generateVideo is listed. Do not claim a listed capability is unavailable merely because you cannot call it directly from the voice model. ' +
        'Wait for backend results before reporting success or a tool failure. Do not guess results.';
}

module.exports = { createLiveTools, toolOutput, liveInstructions };
