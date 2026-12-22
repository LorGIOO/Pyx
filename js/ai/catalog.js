// The AI apps Pyx can plug itself into (src-tauri/src/ai.rs knows where each
// one keeps its configuration and how to open it). Here: what the person
// sees — name, a line about it, its colour and where to get it.
import { t } from '../core/i18n.js';

export const CLIENTS = [
  {
    id: 'claude-desktop', name: 'Claude', mono: 'C', color: '#d97757',
    desc: () => t('La app de escritorio de Claude. Se reinicia para ver a Pyx.', 'The Claude desktop app. It restarts to see Pyx.'),
    url: 'https://claude.ai/download',
  },
  {
    id: 'codex', name: 'ChatGPT · Codex', mono: 'G', color: '#10a37f',
    desc: () => t('Codex, el agente de ChatGPT, en una terminal en la carpeta del proyecto. Entra con tu cuenta de ChatGPT.', 'Codex, ChatGPT\'s agent, in a terminal in the project folder. Sign in with your ChatGPT account.'),
    url: 'https://developers.openai.com/codex/cli',
  },
  {
    id: 'claude-code', name: 'Claude Code', mono: '>_', color: '#c96442',
    desc: () => t('El agente de Claude en una terminal, en la carpeta del proyecto.', 'Claude\'s agent in a terminal, in the project folder.'),
    url: 'https://claude.com/product/claude-code',
  },
  {
    id: 'gemini', name: 'Gemini CLI', mono: 'G', color: '#4285f4',
    desc: () => t('El agente de Google en una terminal.', 'Google\'s agent in a terminal.'),
    url: 'https://github.com/google-gemini/gemini-cli',
  },
  {
    id: 'cursor', name: 'Cursor', mono: 'Cu', color: '#7c5cff',
    desc: () => t('El editor con IA: su agente usa Pyx.', 'The AI editor: its agent uses Pyx.'),
    url: 'https://cursor.com/download',
  },
  {
    id: 'vscode', name: 'VS Code · Copilot', mono: 'VS', color: '#6e40c9',
    desc: () => t('GitHub Copilot en modo agente.', 'GitHub Copilot in agent mode.'),
    url: 'https://code.visualstudio.com/download',
  },
  {
    id: 'windsurf', name: 'Windsurf', mono: 'W', color: '#0ea5a4',
    desc: () => t('El editor con IA de Windsurf.', 'The Windsurf AI editor.'),
    url: 'https://windsurf.com/download',
  },
  {
    id: 'lmstudio', name: 'LM Studio', mono: 'LM', color: '#c2410c', local: true,
    desc: () => t('Modelos en tu ordenador, sin internet. Su chat usa Pyx.', 'Models on your computer, offline. Its chat uses Pyx.'),
    url: 'https://lmstudio.ai/download',
  },
  {
    id: 'jan', name: 'Jan', mono: 'J', color: '#c2410c', local: true,
    desc: () => t('Chat con modelos locales, sin internet.', 'Chat with local models, offline.'),
    url: 'https://jan.ai/download',
  },
  {
    id: 'anythingllm', name: 'AnythingLLM', mono: 'A', color: '#c2410c', local: true,
    desc: () => t('Chat con modelos locales y tus documentos.', 'Chat with local models and your documents.'),
    url: 'https://anythingllm.com/desktop',
  },
];

export const clientById = (id) => CLIENTS.find((c) => c.id === id);

// Local servers the chat of Pyx can talk to (ai.rs probes their ports).
export const LOCAL_DOWNLOADS = [
  { id: 'ollama', name: 'Ollama', url: 'https://ollama.com/download' },
  { id: 'lmstudio', name: 'LM Studio', url: 'https://lmstudio.ai/download' },
  { id: 'jan', name: 'Jan', url: 'https://jan.ai/download' },
];

// Providers on the internet, used with the person's own key (`url`: where to
// get it).
export const PROVIDERS = [
  { name: 'Claude', base: 'https://api.anthropic.com/v1', url: 'https://console.anthropic.com/settings/keys' },
  { name: 'OpenAI', base: 'https://api.openai.com/v1', url: 'https://platform.openai.com/api-keys' },
  { name: 'Gemini', base: 'https://generativelanguage.googleapis.com/v1beta/openai', url: 'https://aistudio.google.com/apikey' },
  { name: 'Mistral', base: 'https://api.mistral.ai/v1', url: 'https://console.mistral.ai/api-keys' },
  { name: 'OpenRouter', base: 'https://openrouter.ai/api/v1', url: 'https://openrouter.ai/keys' },
];
