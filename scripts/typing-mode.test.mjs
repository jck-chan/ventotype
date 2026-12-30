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

// Run the real TypeScript services with isolated OS adapters. These tests never
// post keystrokes, change the system clipboard, or touch the user's settings.
function loadServices(platform, mocks) {
  const modules = new Map();
  function load(path) {
    if (modules.has(path)) return modules.get(path).exports;
    const module = { exports: {} };
    modules.set(path, module);
    const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true }
    });
    runInNewContext(outputText, {
      module, exports: module.exports, crypto: webcrypto, process: { platform },
      setTimeout, clearTimeout, console,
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

function fixture(
  platform,
  patch = {},
  { failInput = false, staleClipboard = false, failMacPasteEvents = false, macVKeyCode = 9, driftClipboardOnce = false } = {}
) {
  const events = [];
  let clipboardText = 'previous clipboard';
  let readCount = 0;
  const load = loadServices(platform, {
    electron: {
      app: { isPackaged: false, getAppPath: () => root },
      clipboard: {
        readText: () => {
          readCount += 1;
          if (driftClipboardOnce && readCount === 2) {
            clipboardText = 'clobbered during settle';
          }
          return clipboardText;
        },
        writeText(text) {
          events.push({ kind: 'copy', text });
          if (!staleClipboard) clipboardText = text;
        }
      }
    },
    koffi: {
      struct: (_name, fields) => fields,
      array: (_type, length) => length,
      sizeof: () => 40,
      load: () => ({
        func(signature) {
          if (signature.includes('type_text')) return (text) => {
            if (failInput) throw new Error('input failed');
            events.push({ kind: 'typing', text });
          };
          if (signature.includes('paste_v_keycode')) return () => {
            assert.equal(signature, 'uint16 paste_v_keycode()');
            return macVKeyCode;
          };
          if (signature.includes('paste_text_key')) {
            assert.equal(signature, 'int paste_text_key(uint16 keycode)');
            const invoke = (keyCode) => {
              if (failMacPasteEvents) return 0;
              if (failInput) throw new Error('input failed');
              events.push({ kind: 'paste', text: clipboardText, keyCode });
              return 1;
            };
            invoke.async = (keyCode, callback) => {
              setTimeout(() => {
                try {
                  callback(null, invoke(keyCode));
                } catch (err) {
                  callback(err);
                }
              }, 0);
            };
            return invoke;
          }
          return (count, inputs, size) => {
            if (failInput) return 0;
            const keys = structuredClone(inputs.map((input) => input.ki));
            const typing = keys[0].dwFlags === 4;
            const text = typing
              ? String.fromCharCode(...keys.filter((key) => key.dwFlags === 4).map((key) => key.wScan))
              : clipboardText;
            events.push({ kind: typing ? 'typing' : 'paste', text, keys, size });
            return count;
          };
        }
      })
    },
    'node:child_process': {
      execFile(command, args, callback) {
        events.push({ kind: 'paste', text: clipboardText, command, args: Array.from(args) });
        callback(failInput ? new Error('input failed') : null, '', '');
      }
    }
  });
  const { defaultSettingsFor } = load('src/shared/types.ts');
  const settings = { ...defaultSettingsFor(platform), ...patch };
  const { Typer } = load('src/main/services/typer.ts');
  return {
    typer: new Typer(() => settings), settings,
    events, clipboardText: () => clipboardText
  };
}

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: legacy settings keep direct typing and copying off`, async () => {
    const f = fixture(platform);
    assert.equal(f.settings.typingMode, 'typing');
    assert.equal(f.settings.copyToClipboard, false);
    await f.typer.type('Hello 你好 👋');
    assert.deepEqual(f.events.map(({ kind, text }) => ({ kind, text })), [
      { kind: 'typing', text: 'Hello 你好 👋' }
    ]);
    assert.equal(f.clipboardText(), 'previous clipboard');
  });

  test(`${platform}: optional copy follows direct typing`, async () => {
    const f = fixture(platform, { copyToClipboard: true });
    await f.typer.type('Hello');
    assert.deepEqual(f.events.map(({ kind }) => kind), ['typing', 'copy']);
    assert.equal(f.clipboardText(), 'Hello');
  });

  for (const copyToClipboard of [false, true]) {
    test(`${platform}: clipboard paste with copying ${copyToClipboard ? 'on' : 'off'}`, async () => {
      const f = fixture(platform, { typingMode: 'paste', copyToClipboard });
      await f.typer.type('你好 👋');
      assert.deepEqual(f.events.map(({ kind }) => kind), copyToClipboard
        ? ['copy', 'paste', 'copy'] : ['copy', 'paste']);
      assert.ok(f.events.every(({ text }) => text === '你好 👋'));
      assert.equal(f.clipboardText(), '你好 👋');
      if (platform === 'win32') {
        assert.deepEqual(f.events[1].keys.map(({ wVk, dwFlags }) => [wVk, dwFlags]), [
          [0x11, 0], [0x56, 0], [0x56, 2], [0x11, 2]
        ]);
        assert.equal(f.events[1].size, 40);
      }
    });
  }

  for (const typingMode of ['typing', 'paste']) {
    test(`${platform}: failed ${typingMode} does not perform the optional copy`, async () => {
      const f = fixture(platform, { typingMode, copyToClipboard: true }, { failInput: true });
      await assert.rejects(f.typer.type('Hello'));
      assert.deepEqual(f.events.map(({ kind }) => kind), typingMode === 'paste' ? ['copy'] : []);
    });
  }
}

test('Linux retains clipboard paste for either mode and copies afterwards', async () => {
  for (const typingMode of ['typing', 'paste']) {
    const f = fixture('linux', { typingMode, copyToClipboard: true });
    await f.typer.type('Hello');
    assert.deepEqual(f.events.map(({ kind }) => kind), ['copy', 'paste', 'copy']);
    assert.equal(f.events[1].command, 'xdotool');
    assert.deepEqual(f.events[1].args, ['key', '--clearmodifiers', 'ctrl+v']);
  }
});

test('both modes enter and copy the same final replacement output', async () => {
  for (const typingMode of ['typing', 'paste']) {
    const f = fixture('darwin', {
      typingMode, copyToClipboard: true,
      textReplacementSets: [
        { enabled: false, replacements: [{ original: 'hello', replacement: 'wrong' }] },
        { enabled: true, replacements: [{ original: 'hello', replacement: 'greetings' }] }
      ]
    });
    await f.typer.type('hello');
    assert.ok(f.events.every(({ text }) => text === 'greetings'));
    assert.equal(f.clipboardText(), 'greetings');
  }
});

test('empty input and text removed by replacements never enter or copy', async () => {
  for (const typingMode of ['typing', 'paste']) {
    const f = fixture('darwin', {
      typingMode, copyToClipboard: true,
      textReplacementSets: [
        { enabled: true, replacements: [{ original: '^remove$', replacement: '', isRegex: true }] }
      ]
    });
    await f.typer.type('');
    await f.typer.type('remove');
    assert.deepEqual(f.events, []);
  }
});

test('a failed clipboard write never pastes stale contents', async () => {
  const f = fixture('darwin', { typingMode: 'paste', copyToClipboard: true }, { staleClipboard: true });
  await assert.rejects(f.typer.type('Hello'), /Clipboard did not update/);
  assert.deepEqual(f.events.map(({ kind }) => kind), ['copy']);
});

test('macOS reports failed paste event creation and skips the optional copy', async () => {
  const f = fixture('darwin', { typingMode: 'paste', copyToClipboard: true }, { failMacPasteEvents: true });
  await assert.rejects(f.typer.type('Hello'), /macOS could not create the paste input events/);
  assert.deepEqual(f.events.map(({ kind }) => kind), ['copy']);
});

test('macOS resolves the layout V keycode and passes it to async paste', async () => {
  const f = fixture('darwin', { typingMode: 'paste' }, { macVKeyCode: 47 });
  await f.typer.type('Hello');
  assert.deepEqual(f.events, [
    { kind: 'copy', text: 'Hello' },
    { kind: 'paste', text: 'Hello', keyCode: 47 }
  ]);
});

test('clipboard drift during settle is rewritten and re-verified before pasting', async () => {
  const f = fixture('darwin', { typingMode: 'paste' }, { driftClipboardOnce: true });
  await f.typer.type('Hello');
  assert.deepEqual(f.events.map(({ kind, text }) => ({ kind, text })), [
    { kind: 'copy', text: 'Hello' },
    { kind: 'copy', text: 'Hello' },
    { kind: 'paste', text: 'Hello' }
  ]);
  assert.equal(f.clipboardText(), 'Hello');
});

test('the selected typing mode persists and reloads; old settings get the default', () => {
  const files = new Map();
  const load = loadServices('darwin', {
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
  assert.equal(store.value.typingMode, 'typing');
  store.update({ typingMode: 'paste' });
  assert.equal(new SettingsStore().value.typingMode, 'paste');
  store.update({ typingMode: 'typing', copyToClipboard: true });
  const reloaded = new SettingsStore().value;
  assert.equal(reloaded.typingMode, 'typing');
  assert.equal(reloaded.copyToClipboard, true);
});
