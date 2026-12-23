import { cli, Strategy } from '@jackwener/opencli/registry';
import { commandsFor } from './clis/_shared/commands.js';
import { provider as alice } from './clis/alice-ai/provider.js';
import { provider as deepseek } from './clis/deepseek-ai/provider.js';
import { provider as gigachat } from './clis/gigachat/provider.js';
import { provider as kimi } from './clis/kimi-ai/provider.js';
import { provider as qwen } from './clis/qwen-ai/provider.js';

// Compatibility entry for OpenCLI 2.1 local plugin installs only.
for (const site of [alice, deepseek, gigachat, kimi, qwen]) {
    for (const command of commandsFor(site)) cli({ ...command, strategy: Strategy.COOKIE });
}
