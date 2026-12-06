import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'preact/test-utils';
import { h, render } from 'preact';
import { FakeSocket as OrpcSocket } from './orpc-test-helpers.js';
import { waitForCondition } from './dom-test-helpers.js';

const window = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window,
  document: window.document,
  navigator: window.navigator,
  HTMLElement: window.HTMLElement,
  Node: window.Node,
  requestAnimationFrame: (callback) => setTimeout(callback, 0),
  cancelAnimationFrame: clearTimeout,
});

const queuedMessage = { id: 'queued-1', role: 'user', content: 'Queued request', status: 'queued' };
const steeredMessage = { id: 'steer-1', role: 'user', content: 'Steered request', status: 'steered' };

const question = { type: 'free_text', question: 'Which report should I use?' };
const answers = [];

class FakeSocket extends OrpcSocket {
  constructor() {
    super(undefined, undefined);
    queueMicrotask(() => {
      this.message({ jsonrpc: '2.0', method: 'conversation:ready', params: { sequence: 0, conversationId: 'thread-1' } });
    });
  }

  respond(socket, request) {
    if (request.method === 'rpc:discover') { this.message({ id: request.id, result: { versions: { rpc: 1 }, scope: 'conversation', methods: ['conversations:context', 'composer-state:save', 'chat:send', 'chat:answer-question'] } }); return; }
    if (request.method === 'chat:answer-question') {
      answers.push(request.json.params);
      this.message({ id: request.id, result: true });
      return;
    }
    if (request.method !== 'conversations:context') return;
    this.message({
      id: request.id,
      result: {
        conversation: { id: 'thread-1', title: 'Pending test', isBot: true, model: 'model:one', projectPath: 'C:\\Code\\avi' },
        messages: [
          { id: 'user-1', role: 'user', content: 'Sent request' },
          { id: 'assistant-1', role: 'assistant', content: 'Sent answer', segments: [
            { type: 'tool-call', name: 'send_user_message', status: 'completed', resultText: 'Message delivered to the user.', argumentsText: JSON.stringify({ content: [{ type: 'text', text: 'A bot update' }] }) },
            { type: 'tool-call', name: 'send_user_prompt', status: 'running', argumentsText: JSON.stringify({ questions: [question] }) },
          ] },
          queuedMessage,
          steeredMessage,
        ],
        messagePage: { cursor: null, hasMore: false },
        queue: { steer: [steeredMessage], queued: [queuedMessage] },
        run: { active: true, startedAt: 1 },
        approvals: [],
        questions: [{ questionId: 'bot-question', questions: [question] }],
        semaphoreWaits: [],
        tasks: [],
        sideChats: [],
        subagents: [],
        rubberDucks: [],
        composer: { permissionMode: 'approve_for_me', model: 'model:one', reasoningEffort: null, workMode: null, ultraMode: false, draftText: '', attachments: [] },
        contextUsage: { tokens: 100, limit: 1000 },
      },
    });
  }
}

globalThis.WebSocket = FakeSocket;

let WorkspacePage;

beforeAll(async () => {
  ({ WorkspacePage } = await import('../src/components/WorkspacePage.jsx'));
});

afterEach(() => {
  document.body.replaceChildren();
});

describe('chat view pending queue messages', () => {
  test('shows bot deliveries and keeps queue strips and pending questions separate', async () => {
    const root = document.createElement('div');
    document.body.append(root);
    act(() => render(h(WorkspacePage, {
      connection: { id: 'connection-1', label: 'Test Avi', serverUrl: 'http://localhost:18991', apiKey: 'synthetic' },
      globalClient: { request: () => Promise.resolve() },
      discovery: { appVersion: 'test', apiVersion: 1, versions: { core: 2, mcp: { latest: 1 } } },
      models: [{ id: 'model:one', name: 'Model One', reasoning: [] }],
      conversations: [{ id: 'thread-1', title: 'Pending test', model: 'model:one', projectPath: 'C:\\Code\\avi' }],
      folders: [],
      onRefresh() {},
      onExit() {},
    }), root));

    {
      const started = Date.now();
      while (!root.textContent.includes('Sent answer') && Date.now() - started < 2000) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    }

    const timeline = root.querySelector('.conversation-scroll');
    expect(timeline.textContent).toContain('Sent request');
    expect(timeline.textContent).toContain('Sent answer');
    expect(timeline.textContent).not.toContain('Queued request');
    expect(timeline.textContent).not.toContain('Steered request');
    expect(root.querySelectorAll('.conversation-scroll .message.user')).toHaveLength(1);

    expect(root.querySelector('[aria-label="Queue messages"]').textContent).toContain('Queued request');
    expect(root.querySelector('[aria-label="Steer messages"]').textContent).toContain('Steered request');
    expect(timeline.querySelector('[aria-label="Message from bot"]').textContent).toBe('A bot update');

    act(() => root.querySelector('[aria-label="Open auxiliary panel"]').click());
    const form = root.querySelector('.attention-card.question');
    expect(form.textContent).toContain(question.question);
    const input = form.querySelector('input');
    act(() => {
      input.value = 'July';
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    const submit = form.querySelector('button[type="submit"]');
    expect(submit.disabled).toBe(false);
    act(() => submit.click());
    await waitForCondition('answered question to leave the panel', () => !root.querySelector('.attention-card.question'));
    expect(answers).toEqual([{ questionId: 'bot-question', answers: [{ question: question.question, answer: 'July' }] }]);
    act(() => render(null, root));
  });
});
