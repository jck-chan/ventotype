import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);

function loadModules(mocks = {}, globals = {}) {
  const modules = new Map();
  function load(path) {
    if (modules.has(path)) return modules.get(path).exports;
    const module = { exports: {} };
    modules.set(path, module);
    const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true }
    });
    runInNewContext(outputText, {
      module, exports: module.exports, crypto: webcrypto, process: { platform: 'darwin' },
      setTimeout, clearTimeout, console, Buffer, URL, Response, FormData, Blob, AbortController,
      ...globals,
      require(id) {
        if (Object.hasOwn(mocks, id)) return mocks[id];
        if (id.startsWith('@shared/')) return load(join(root, 'src/shared', `${id.slice(8)}.ts`));
        if (id.startsWith('.')) return load(resolve(dirname(path), `${id}.ts`));
        return require(id);
      }
    }, { filename: path });
    return module.exports;
  }
  return (path) => load(join(root, path));
}

test('default <t>...</t> and <type>...</type> regex replacements strip preambles and postambles across newlines', () => {
  const load = loadModules();
  const { DEFAULT_TAG_REGEX_REPLACEMENTS, DEFAULT_CLEANUP_TAG_REGEX_REPLACEMENTS } = load('src/shared/types.ts');
  const { applyModelReplacements } = load('src/shared/model-replacements.ts');

  const wrapped = 'Sure, here is the cleaned text:\n<t>Hello world.\nSecond line.</t>\nLet me know!';
  assert.equal(applyModelReplacements(wrapped, DEFAULT_TAG_REGEX_REPLACEMENTS).trim(), 'Hello world.\nSecond line.');

  const wrappedCleanup = 'Sure, here is the cleaned text:\n<type>Hello world.\nSecond line.</type>\nLet me know!';
  assert.equal(applyModelReplacements(wrappedCleanup, DEFAULT_CLEANUP_TAG_REGEX_REPLACEMENTS).trim(), 'Hello world.\nSecond line.');

  const plain = 'No tags at all.';
  assert.equal(applyModelReplacements(plain, DEFAULT_TAG_REGEX_REPLACEMENTS).trim(), 'No tags at all.');
  assert.equal(applyModelReplacements(plain, DEFAULT_CLEANUP_TAG_REGEX_REPLACEMENTS).trim(), 'No tags at all.');
});

test('migration 006 + 007 migrate profiles.json to providers.json, models.json, and modes.json', () => {
  const load = loadModules();
  const { splitProfilesIntoModesAndModels } = load('src/main/user-data/migrations/006-modes-and-models.ts');
  const { extractProviders } = load('src/main/user-data/migrations/007-extract-providers.ts');
  const { DEFAULT_TAG_REGEX_REPLACEMENTS } = load('src/shared/types.ts');

  const files = new Map([
    ['data/profiles.json', {
      activeProfileId: 'p-chat',
      profiles: [
        {
          id: 'p-whisper',
          name: 'OpenAI Whisper',
          type: 'openai-transcribe',
          baseURL: 'https://api.openai.com/v1',
          apiKey: 'sk-1',
          model: 'whisper-1',
          language: 'en',
          regexReplacements: [{ pattern: 'foo', replacement: 'bar' }]
        },
        {
          id: 'p-whisper-2',
          name: 'OpenAI GPT Transcribe',
          type: 'openai-transcribe',
          baseURL: 'https://api.openai.com/v1',
          apiKey: 'sk-1',
          model: 'gpt-4o-transcribe',
          language: ''
        },
        {
          id: 'p-chat',
          name: 'Gemini Chat',
          type: 'openai-chat',
          baseURL: 'https://openrouter.ai/api/v1',
          apiKey: 'sk-2',
          model: 'google/gemini-2.5-flash',
          language: '',
          prompt: ''
        }
      ]
    }]
  ]);

  const ctx = {
    userDataDir: '/test',
    readJson: (p) => (files.has(p) ? structuredClone(files.get(p)) : null),
    writeJson: (p, v) => files.set(p, structuredClone(v)),
    deleteFile: (p) => files.delete(p),
    fileExists: (p) => files.has(p),
    mkdir: () => {},
    moveFile: () => {},
    log: () => {}
  };

  splitProfilesIntoModesAndModels.up(ctx);
  extractProviders.up(ctx);

  assert.equal(files.has('data/profiles.json'), false);
  const providersData = files.get('data/providers.json');
  const modelsData = files.get('data/models.json');
  const modesData = files.get('data/modes.json');

  // Identical (baseURL, apiKey) pairs are deduplicated into one provider.
  assert.equal(providersData.providers.length, 2);
  assert.equal(providersData.providers[0].name, 'OpenAI');
  assert.equal(providersData.providers[1].name, 'OpenRouter');

  assert.equal(modelsData.transcriptionModels.length, 3);
  assert.deepEqual(modelsData.cleanupModels, []);
  assert.equal(modelsData.transcriptionModels[0].providerId, providersData.providers[0].id);
  assert.equal(modelsData.transcriptionModels[1].providerId, providersData.providers[0].id);
  assert.equal(modelsData.transcriptionModels[2].providerId, providersData.providers[1].id);
  assert.equal('baseURL' in modelsData.transcriptionModels[0], false);
  assert.equal('apiKey' in modelsData.transcriptionModels[0], false);
  assert.deepEqual(modelsData.transcriptionModels[0].regexReplacements, [{ pattern: 'foo', replacement: 'bar' }]);
  assert.deepEqual(modelsData.transcriptionModels[2].regexReplacements, structuredClone(DEFAULT_TAG_REGEX_REPLACEMENTS));

  assert.equal(modesData.modes.length, 3);
  const activeMode = modesData.modes.find((m) => m.id === modesData.activeModeId);
  assert.equal(activeMode.name, 'Gemini Chat');
  assert.equal(activeMode.transcriptionModelId, 'p-chat');
  assert.equal(activeMode.cleanupModelId, null);
});

test('Transcriber.transcribe and cleanText resolve providers, apply <t>...</t> regex, and pass reasoning_effort', async () => {
  const requests = [];
  const load = loadModules({
    './logger': { log: { info() {}, warn() {}, error() {} } },
    '@ai-sdk/gateway': { createGateway: () => { throw new Error('unused'); } },
    ai: { generateText: () => { throw new Error('unused'); }, transcribe: () => { throw new Error('unused'); } }
  }, {
    fetch: async (url, init) => {
      requests.push({ url, headers: init.headers, body: init.body });
      if (String(url).endsWith('/audio/transcriptions')) {
        return Response.json({ text: 'um hello uh world' });
      }
      const parsedBody = JSON.parse(init.body);
      const isChatTranscribe = Array.isArray(parsedBody.messages?.[1]?.content);
      return Response.json({
        choices: [{ message: { content: isChatTranscribe ? 'Here you go:\n<t>Hello world.</t>' : 'Here you go:\n<type>Hello world.</type>' } }]
      });
    }
  });

  const {
    DEFAULT_CLEANUP_PROMPT,
    DEFAULT_CLEANUP_TAG_REGEX_REPLACEMENTS,
    DEFAULT_TAG_REGEX_REPLACEMENTS,
    defaultSettingsFor
  } = load('src/shared/types.ts');
  const { Transcriber } = load('src/main/services/transcriber.ts');
  const { DictationController } = load('src/main/services/dictation-controller.ts');

  const provider = {
    id: 'prov-1',
    name: 'Example',
    baseURL: 'https://api.example.com/v1',
    apiKey: 'secret-key'
  };
  const transcribeModel = {
    id: 'm-stt',
    name: 'Whisper',
    type: 'openai-transcribe',
    providerId: 'prov-1',
    model: 'whisper-1',
    language: '',
    prompt: 'should-not-be-sent',
    customArgs: {
      temperature: 0,
      keyterms: ['VentoType', 'PolyU']
    },
    regexReplacements: []
  };
  const cleanupModel = {
    id: 'm-clean',
    name: 'Cleaner',
    type: 'openai-chat',
    providerId: 'prov-1',
    model: 'gpt-5-mini',
    reasoningEffort: 'low',
    prompt: '',
    regexReplacements: DEFAULT_CLEANUP_TAG_REGEX_REPLACEMENTS
  };
  const settings = {
    ...defaultSettingsFor('darwin'),
    providers: [provider],
    transcriptionModels: [transcribeModel],
    cleanupModels: [cleanupModel],
    modes: [{ id: 'mode-1', name: 'Clean', transcriptionModelId: 'm-stt', cleanupModelId: 'm-clean' }],
    activeModeId: 'mode-1',
    textReplacementSets: [
      {
        id: '00000000-0000-4000-8000-000000000001',
        filename: 'mixed.json',
        enabled: true,
        replacements: [
          { original: 'world', replacement: 'VentoType', afterCleanup: false },
          { original: 'Hello world.', replacement: 'Hello VentoType!', afterCleanup: true }
        ]
      }
    ]
  };

  const typed = [];
  const transcriber = new Transcriber(() => settings);
  const typer = { type: async (text) => typed.push(text) };
  const controller = new DictationController(transcriber, typer, () => settings);

  controller.toggle(); // idle -> recording
  await controller.handleAudio(new Uint8Array([1, 2, 3]).buffer, 'audio/mp3');

  assert.deepEqual(typed, ['Hello VentoType!']);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].headers.Authorization, 'Bearer secret-key');
  assert.equal(requests[0].body.get('prompt'), null);
  assert.equal(requests[0].body.get('temperature'), '0');
  assert.deepEqual(requests[0].body.getAll('keyterms'), ['VentoType', 'PolyU']);
  assert.equal(requests[1].headers.Authorization, 'Bearer secret-key');
  const cleanupBody = JSON.parse(requests[1].body);
  assert.equal(cleanupBody.reasoning_effort, 'low');
  assert.equal(cleanupBody.messages[0].content, 'You are a transcription cleanup agent.');
  assert.equal(
    cleanupBody.messages[1].content,
    `${DEFAULT_CLEANUP_PROMPT}\n\n<text>\num hello uh VentoType\n</text>`
  );

  // Empty reasoningEffort omits `reasoning_effort` from the payload.
  await transcriber.cleanText('test', { ...cleanupModel, reasoningEffort: '' });
  const defaultBody = JSON.parse(requests[2].body);
  assert.equal('reasoning_effort' in defaultBody, false);

  // Chat transcription uses "You are an audio transcription agent." as system prompt and puts the instruction + audio in the user message.
  const chatTranscribe = await transcriber.transcribe(
    { audio: new Uint8Array([1, 2, 3]).buffer, mimeType: 'audio/mp3' },
    {
      ...transcribeModel,
      type: 'openai-chat',
      model: 'gemini-2.5-flash',
      prompt: 'Transcribe cleanly in <t>...</t>.',
      customArgs: { temperature: 0, provider: { order: ['groq'] } },
      regexReplacements: DEFAULT_TAG_REGEX_REPLACEMENTS
    }
  );
  assert.equal(chatTranscribe.text, 'Hello world.');
  const chatTranscribeBody = JSON.parse(requests[3].body);
  assert.equal(chatTranscribeBody.temperature, 0);
  assert.deepEqual(chatTranscribeBody.provider, { order: ['groq'] });
  assert.equal(chatTranscribeBody.messages[0].content, 'You are an audio transcription agent.');
  assert.equal(chatTranscribeBody.messages[1].content[0].text, 'Transcribe cleanly in <t>...</t>.');
});

test('SettingsStore reconciles models and modes when providers or models are deleted', () => {
  const files = new Map();
  const load = loadModules({
    electron: { app: { getPath: () => '/test-user-data' } },
    '../user-data/runner': { runUserDataMigrations() {} },
    '../user-data/json-io': {
      readJsonFile: (path) => files.get(path),
      writeJsonAtomic: (path, value) => files.set(path, structuredClone(value))
    },
    './text-replacement-sets': { readTextReplacementSets: () => [] }
  });

  const { SettingsStore } = load('src/main/services/settings-store.ts');
  const store = new SettingsStore();
  const prov1 = store.value.providers[0];
  const prov2 = { id: 'prov-2', name: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1', apiKey: 'sk-2' };
  store.updateProviderStructure([prov1, prov2]);

  const stt1 = store.value.transcriptionModels[0];
  const cleaner = {
    id: 'cleanup-1',
    name: 'Cleaner',
    type: 'openai-chat',
    providerId: prov2.id,
    model: 'gpt-4o-mini',
    reasoningEffort: 'minimal',
    regexReplacements: []
  };

  store.updateModelStructure('text', [cleaner]);
  store.updateModes(
    [{ id: 'mode-1', name: 'Main', transcriptionModelId: stt1.id, cleanupModelId: cleaner.id }],
    'mode-1'
  );
  assert.equal(store.value.cleanupModels[0].providerId, prov2.id);

  // Deleting prov2 clears providerId on models referencing it (never reassigns to prov1).
  store.updateProviderStructure([prov1]);
  assert.equal(store.value.cleanupModels[0].providerId, '');

  // Deleting the last provider is allowed and persists [].
  store.updateProviderStructure([]);
  assert.deepEqual(store.value.providers, []);
  assert.equal(store.value.transcriptionModels[0].providerId, '');
  assert.deepEqual(new SettingsStore().value.providers, []);

  // Deleting the cleanup model clears cleanupModelId on modes referencing it.
  store.updateModelStructure('text', []);
  assert.equal(store.value.modes[0].cleanupModelId, null);

  // Deleting a transcription model clears transcriptionModelId (never reassigns to another model),
  // and deleting the last transcription model is allowed.
  store.updateModelStructure('transcribe', []);
  assert.deepEqual(store.value.transcriptionModels, []);
  assert.equal(store.value.modes[0].transcriptionModelId, '');
  assert.deepEqual(new SettingsStore().value.transcriptionModels, []);

  // Deleting the last mode is also allowed.
  store.updateModes([], '');
  assert.deepEqual(store.value.modes, []);
  assert.equal(store.value.activeModeId, '');
  assert.deepEqual(new SettingsStore().value.modes, []);
});

test('buildVercelTranscribeOptions passes customArgs through directly and merges openai language', () => {
  const load = loadModules({
    './logger': { log: { info() {}, warn() {}, error() {} } },
    '@ai-sdk/gateway': { createGateway: () => () => ({}) },
    ai: { generateText: async () => ({ text: '', response: { body: {} } }), transcribe: async () => ({ text: '' }) }
  });
  const { buildVercelTranscribeOptions } = load('src/main/services/transcriber.ts');

  assert.deepEqual(
    structuredClone(buildVercelTranscribeOptions('fish-audio/transcribe-2-pro', '', {
      providerOptions: { fishAudio: { keyterms: ['Claude'] } }
    })),
    { providerOptions: { fishAudio: { keyterms: ['Claude'] } } }
  );

  assert.deepEqual(
    structuredClone(buildVercelTranscribeOptions('openai/whisper-1', 'zh', {
      providerOptions: { openai: { prompt: 'VentoType' } }
    })),
    { providerOptions: { openai: { language: 'zh', prompt: 'VentoType' } } }
  );

  assert.deepEqual(
    structuredClone(buildVercelTranscribeOptions('openai/whisper-1', '', undefined)),
    {}
  );
});

test('Transcriber.cleanText supports openai-tool and vercel-tool with type_text tool calling', async () => {
  const fetchRequests = [];
  const vercelCalls = [];

  const load = loadModules({
    './logger': { log: { info() {}, warn() {}, error() {} } },
    '@ai-sdk/gateway': { createGateway: () => (modelId) => ({ provider: 'vercel', modelId }) },
    ai: {
      jsonSchema: (schema) => ({ jsonSchema: schema }),
      tool: (def) => ({ ...def, __isTool: true }),
      transcribe: async () => ({ text: '' }),
      generateText: async (opts) => {
        vercelCalls.push(opts);
        return {
          text: '',
          toolCalls: [
            {
              toolCallId: 'call_vercel_1',
              toolName: 'type_text',
              input: { text: 'Cleaned via Vercel tool.' }
            }
          ],
          response: { body: { id: 'resp_vercel' } }
        };
      }
    }
  }, {
    fetch: async (url, init) => {
      fetchRequests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return Response.json({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: 'call_openai_1',
                  type: 'function',
                  function: {
                    name: 'type_text',
                    arguments: JSON.stringify({ text: 'Cleaned via OpenAI tool.' })
                  }
                }
              ]
            }
          }
        ]
      });
    }
  });

  const { DEFAULT_CLEANUP_TOOL_PROMPT, defaultSettingsFor } = load('src/shared/types.ts');
  const { Transcriber, TYPE_TEXT_TOOL_NAME } = load('src/main/services/transcriber.ts');

  const openaiProvider = { id: 'p-oa', name: 'OpenAI', baseURL: 'https://api.openai.com/v1', apiKey: 'sk-oa' };
  const vercelProvider = { id: 'p-vc', name: 'Vercel', baseURL: 'https://ai-gateway.vercel.sh/v4/ai', apiKey: 'vck-1' };
  const openaiToolModel = {
    id: 'm-oa-tool',
    name: 'OpenAI Tool Cleaner',
    type: 'openai-tool',
    providerId: 'p-oa',
    model: 'gpt-5-mini',
    reasoningEffort: 'low',
    prompt: '',
    regexReplacements: []
  };
  const vercelToolModel = {
    id: 'm-vc-tool',
    name: 'Vercel Tool Cleaner',
    type: 'vercel-tool',
    providerId: 'p-vc',
    model: 'openai/gpt-5-mini',
    reasoningEffort: 'minimal',
    prompt: '',
    regexReplacements: []
  };

  const settings = {
    ...defaultSettingsFor('darwin'),
    providers: [openaiProvider, vercelProvider],
    cleanupModels: [openaiToolModel, vercelToolModel]
  };
  const transcriber = new Transcriber(() => settings);

  // OpenAI tool calling
  const oaRes = await transcriber.cleanText('um hello world', openaiToolModel);
  assert.equal(oaRes.ok, true);
  assert.equal(oaRes.text, 'Cleaned via OpenAI tool.');
  assert.equal(fetchRequests.length, 1);
  assert.equal(fetchRequests[0].body.tools[0].function.name, TYPE_TEXT_TOOL_NAME);
  assert.deepEqual(fetchRequests[0].body.tool_choice, {
    type: 'function',
    function: { name: TYPE_TEXT_TOOL_NAME }
  });
  assert.equal(fetchRequests[0].body.reasoning_effort, 'low');
  assert.equal(
    fetchRequests[0].body.messages[1].content,
    `${DEFAULT_CLEANUP_TOOL_PROMPT}\n\n<text>\num hello world\n</text>`
  );

  // Vercel AI SDK tool calling
  const vcRes = await transcriber.cleanText('uh test vercel', vercelToolModel);
  assert.equal(vcRes.ok, true);
  assert.equal(vcRes.text, 'Cleaned via Vercel tool.');
  assert.equal(vercelCalls.length, 1);
  assert.deepEqual(structuredClone(vercelCalls[0].toolChoice), { type: 'tool', toolName: TYPE_TEXT_TOOL_NAME });
  assert.equal(vercelCalls[0].reasoning, 'minimal');
  assert.equal(Boolean(vercelCalls[0].tools[TYPE_TEXT_TOOL_NAME]), true);
  assert.equal(
    vercelCalls[0].messages[0].content,
    `${DEFAULT_CLEANUP_TOOL_PROMPT}\n\n<text>\nuh test vercel\n</text>`
  );
});
