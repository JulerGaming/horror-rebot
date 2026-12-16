const test = require('node:test');
const assert = require('node:assert/strict');
const { createSpeakerAgent } = require('../live-speakers');

const endCallTool = { type: 'function', name: 'end_call' };

test('group-call turns execute tools and deliver replies under each authenticated speaker', async () => {
    const contexts = [], executed = [], replies = [], present = [];
    const controller = new AbortController();
    const agent = createSpeakerAgent({
        signal: controller.signal,
        endCall() {},
        endCallTool,
        async isPresent(id) { present.push(id); return true; },
        async createContext(speaker) {
            contexts.push(speaker.id);
            return {
                instructions: 'Private skills are available to this sender.',
                tools: [{ type: 'function', name: 'list_skills' }],
                async executeTool(name) {
                    executed.push({ id: speaker.id, name });
                    return JSON.stringify({ owner: speaker.id });
                },
                async deliverReply(content) { replies.push({ id: speaker.id, content }); },
                async close() {},
            };
        },
        createClient(id) {
            return {
                discordModelChoice: 'gpt-test',
                responses: {
                    async create({ input }) {
                        if (!input.some(item => item.type === 'function_call_output')) {
                            return { output: [{ type: 'function_call', call_id: id, name: 'list_skills', arguments: '{}' }] };
                        }
                        return { output: [{ type: 'message', content: [{ type: 'output_text', text: `Done for ${id}` }] }] };
                    },
                },
            };
        },
    });

    const results = await Promise.all([
        agent.submit({ id: 'owner', displayName: 'Owner' }, 'Make my image'),
        agent.submit({ id: 'friend', displayName: 'Friend' }, 'List my skills'),
    ]);

    assert.deepEqual(results, ['Done for owner', 'Done for friend']);
    assert.deepEqual(contexts, ['owner', 'friend']);
    assert.deepEqual(executed, [
        { id: 'owner', name: 'list_skills' },
        { id: 'friend', name: 'list_skills' },
    ]);
    assert.deepEqual(replies, [
        { id: 'owner', content: 'Done for owner' },
        { id: 'friend', content: 'Done for friend' },
    ]);
    assert.deepEqual(present, ['owner', 'owner', 'friend', 'friend']);
    await agent.close();
});

test('non-request speech is ignored and cannot execute tools', async () => {
    const executed = [], replies = [];
    const agent = createSpeakerAgent({
        signal: new AbortController().signal,
        endCall() {},
        endCallTool,
        async isPresent() { return true; },
        async createContext() {
            return {
                instructions: '',
                tools: [{ type: 'function', name: 'list_skills' }],
                async executeTool(name) { executed.push(name); },
                async deliverReply(content) { replies.push(content); },
                async close() {},
            };
        },
        createClient() {
            return { responses: { async create() { return { output_text: '[NO_RESPONSE]', output: [] }; } } };
        },
    });
    assert.equal(await agent.submit({ id: 'friend' }, 'I was talking to my friend'), null);
    assert.deepEqual(executed, []);
    assert.deepEqual(replies, []);
    await agent.close();
});
