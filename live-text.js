// Route only verified replies in the active call's voice-channel text chat.
async function routeLiveTextReply(message, { call, botId }) {
    if (!call || message.author.bot || message.webhookId || !message.reference?.messageId ||
        message.channel.id !== call.channelId || message.member?.voice?.channelId !== call.channelId ||
        (!call.everyone && message.author.id !== call.userId)) return false;
    let referenced;
    try { referenced = await message.fetchReference(); }
    catch { return false; }
    if (referenced.author?.id !== botId) return false;
    const text = message.content?.trim();
    const accepted = text && await call.submitText({
        id: message.author.id,
        displayName: message.member.displayName || message.author.username,
    }, text);
    if (!accepted) {
        await message.reply({ content: text
            ? 'The live call is not ready or is busy. Please try again shortly.'
            : 'Please include text for the live AI to respond to.', allowedMentions: { parse: [], repliedUser: false } });
    }
    return true;
}

module.exports = { routeLiveTextReply };
