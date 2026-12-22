import { cli, Strategy } from '@jackwener/opencli/registry';
import { commandsFor } from './plugins/_shared/commands.js';
import { provider as alice } from './plugins/alice-ai/provider.js';
import { provider as deepseek } from './plugins/deepseek-ai/provider.js';
import { provider as gigachat } from './plugins/gigachat/provider.js';
import { provider as kimi } from './plugins/kimi-ai/provider.js';
import { provider as qwen } from './plugins/qwen-ai/provider.js';

// Local installs scan the repository root rather than the remote monorepo entries.
for (const site of [alice, deepseek, gigachat, kimi, qwen]) {
    for (const command of commandsFor(site)) cli({ ...command, strategy: Strategy.COOKIE });
}
