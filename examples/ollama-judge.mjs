// Optional adapter for OPENCLI_QWEN_JUDGE. Run with an installed local model name.
// Protocol: https://docs.ollama.com/api/chat
import { readFileSync } from 'node:fs';

const model = process.argv[2];
if (!model || /cloud/i.test(model)) throw new Error('Specify a locally installed Ollama model');
const { instructions, prompt, answers } = JSON.parse(readFileSync(0, 'utf8'));
const response = await fetch('http://127.0.0.1:11434/api/chat', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(55000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
        model, stream: false, format: 'json',
        messages: [
            { role: 'system', content: instructions + ' Answer 1 is answers[0]; answer 2 is answers[1].' },
            { role: 'user', content: JSON.stringify({ prompt, answers }) },
        ],
    }),
});
if (!response.ok) throw new Error('Ollama request failed');
const { message } = await response.json();
const { choice } = JSON.parse(message.content);
console.log(JSON.stringify({ choice }));
