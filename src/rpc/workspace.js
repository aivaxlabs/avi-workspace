import { METHODS, normalizeModelsResult, supportsMethod } from './contracts.js';

export async function loadWorkspaceState(client, discovery, includeModels = false, options) {
  const optional = (method, params) => supportsMethod(discovery, method)
    ? client.request(method, params, options)
    : null;
  const [conversations, folders, bots, tags, sidebarStatus, catalog] = await Promise.all([
    client.request(METHODS.listConversations, undefined, options),
    client.request(METHODS.listFolders, undefined, options),
    optional(METHODS.listBots, { includeData: false }),
    optional(METHODS.listTags),
    optional(METHODS.sidebarStatus),
    includeModels ? client.request(METHODS.models, undefined, options).then(normalizeModelsResult) : null,
  ]);
  if (!Array.isArray(conversations) || !Array.isArray(folders)) throw new Error('Invalid Avi sidebar response.');
  const state = {
    conversations,
    folders,
    bots: bots?.bots ?? [],
    schedulerSnooze: bots?.schedulerSnooze ?? { active: false, mode: null, until: null },
    tags: tags?.tags ?? [],
    sidebarStatus: sidebarStatus ?? {},
  };
  if (catalog) {
    state.models = catalog.models;
    state.lastModel = catalog.lastModel;
    state.intelligenceLevels = catalog.defaultModels?.intelligence?.levels ?? [];
    state.messageDeliveryMode = catalog.messageDeliveryMode;
  }
  return state;
}

export function pendingThreads(sidebar, conversations, bots = []) {
  const pending = new Map();
  for (const id of sidebar?.inputPendingConversationIds ?? []) pending.set(id, 'Reply');
  for (const id of sidebar?.approvalPendingConversationIds ?? []) pending.set(id, 'Review');
  if (!pending.size) return [];
  const titles = new Map(conversations.map(({ id, title }) => [id, title]));
  for (const bot of bots) titles.set(bot.conversationId, bot.name);
  return Array.from(pending, ([id, action]) => ({ id, action, title: titles.get(id) || 'Pending thread' }));
}
