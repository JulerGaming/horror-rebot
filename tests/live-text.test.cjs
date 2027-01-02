const { test } = require('node:test');
const assert = require('node:assert/strict');
const { routeLiveTextReply } = require('../live-text');

function fixture() {
    const received = [], notices = [];
    const call = { channelId: 'voice', userId: 'caller', everyone: false,
        async submitText(...args) { received.push(args); return true; } };
    const message = {
        author: { id: 'caller', username: 'Caller' }, channel: { id: 'voice' },
        member: { displayName: 'Caller', voice: { channelId: 'voice' } },
        reference: { messageId: 'reply-target' }, content: 'Tell me more',
        async fetchReference() { return { author: { id: 'bot' } }; },
        async reply(value) { notices.push(value); },
    };
    return { call, message, received, notices };
}

test('routes a verified bot reply without requiring a mention', async () => {
    const f = fixture();
    assert.equal(await routeLiveTextReply(f.message, { call: f.call, botId: 'bot' }), true);
    assert.deepEqual(f.received, [[{ id: 'caller', displayName: 'Caller' }, 'Tell me more']]);
});

test('unrelated messages and unauthorized senders stay out of the call', async () => {
    for (const mutate of [
        f => { f.call = null; },
        f => { f.message.reference = null; },
        f => { f.message.channel.id = 'other'; },
        f => { f.message.member.voice.channelId = 'other'; },
        f => { f.message.author.id = 'other'; },
        f => { f.message.author.bot = true; },
        f => { f.message.webhookId = 'webhook'; },
        f => { f.message.fetchReference = async () => ({ author: { id: 'other' } }); },
        f => { f.message.fetchReference = async () => { throw new Error('Deleted'); }; },
    ]) {
        const f = fixture(); mutate(f);
        assert.equal(await routeLiveTextReply(f.message, { call: f.call, botId: 'bot' }), false);
        assert.equal(f.received.length, 0);
    }
});

test('group replies retain the actual sender identity', async () => {
    const f = fixture(); f.call.everyone = true; f.message.author.id = 'friend';
    assert.equal(await routeLiveTextReply(f.message, { call: f.call, botId: 'bot' }), true);
    assert.equal(f.received[0][0].id, 'friend');
});

test('unready calls and empty replies are handled without starting another chat', async () => {
    for (const empty of [false, true]) {
        const f = fixture();
        f.call.submitText = async () => false;
        if (empty) f.message.content = '';
        assert.equal(await routeLiveTextReply(f.message, { call: f.call, botId: 'bot' }), true);
        assert.equal(f.notices.length, 1);
    }
});
