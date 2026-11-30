/**
 * Speaks completed assistant messages through the local voice bridge.
 * The bridge performs TTS and plays audio on the Windows default output.
 */
const BRIDGE = 'http://127.0.0.1:8765';

export function apply(ctx) {
  ctx.effect(() => ctx.on('session/event', (session, event) => {
    if (event?.type !== 'assistant/message') return;
    // SessionEvent shape is { type, seq, time, data }: the message lives in data.message.
    const blocks = event.data?.message?.content;
    if (!Array.isArray(blocks)) return;
    // Intermediate steps that call tools are not answers: speaking them is noise.
    if (blocks.some((block) => block && block.type === 'tool-call')) return;
    const text = blocks
      .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n')
      .replace(/[*_#`>]+/g, '')
      .replace(/https?:\/\/\S+/g, '')
      .trim();
    if (!text) return;
    void fetch(BRIDGE + '/say', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text.slice(0, 1400), voice: 'eugene' }),
    }).catch(() => {});
  }));
}
