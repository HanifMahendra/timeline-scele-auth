import { DISCORD_SLASH_COMMANDS, deriveAppIdFromBotToken } from '../src/discord/discordBot.js';

const botToken = String(process.env.DISCORD_BOT_TOKEN || '').trim();
const appId = String(process.env.DISCORD_APP_ID || '').trim() || deriveAppIdFromBotToken(botToken);

if (!appId || !botToken) {
  console.error('Missing DISCORD_APP_ID or DISCORD_BOT_TOKEN environment variables.');
  process.exit(1);
}

const url = `https://discord.com/api/v10/applications/${encodeURIComponent(appId)}/commands`;
const response = await fetch(url, {
  method: 'PUT',
  headers: {
    Authorization: `Bot ${botToken}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify(DISCORD_SLASH_COMMANDS),
});

if (!response.ok) {
  const body = await response.text();
  console.error(`Failed to register Discord commands (${response.status}):`, body);
  process.exit(1);
}

const registered = await response.json();
console.log(`Registered ${registered.length} Discord slash commands:`, registered.map((c) => `/${c.name}`).join(', '));
