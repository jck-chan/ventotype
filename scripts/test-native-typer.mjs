import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
  console.log('Native macOS typing tests skipped on this platform.');
  process.exit(0);
}

const root = fileURLToPath(new URL('..', import.meta.url));
const directory = mkdtempSync(join(tmpdir(), 'ventotype-native-tests-'));
const executable = join(directory, 'typer-tests');
try {
  execFileSync('swiftc', [
    '-parse-as-library', 'native/typer.swift', 'native/tests/typer-tests.swift', '-o', executable
  ], { cwd: root, stdio: 'inherit' });
  execFileSync(executable, [], { stdio: 'inherit' });
} finally {
  rmSync(directory, { recursive: true, force: true });
}
