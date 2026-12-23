import { cli, Strategy } from '@jackwener/opencli/registry';
import { commandsFor } from '../_shared/commands.js';
import { provider } from './provider.js';

for (const command of commandsFor(provider)) cli({ ...command, strategy: Strategy.COOKIE });
