import * as fs from 'fs';
import * as path from 'path';

import { isRecord } from '../../shared/factory.js';

export interface ProjectCommands {
  setupCommand: string;
  verifyCommand: string;
}

function read(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function nodeCommands(root: string, files: Set<string>): ProjectCommands | undefined {
  let manifest: unknown;
  try {
    manifest = JSON.parse(read(path.join(root, 'package.json')));
  } catch {
    return;
  }
  const scripts = isRecord(manifest) && isRecord(manifest.scripts) ? manifest.scripts : {};
  const has = (name: string) =>
    typeof scripts[name] === 'string' && !String(scripts[name]).includes('no test specified');
  const script = has('test') ? 'test' : has('build') ? 'build' : undefined;
  const [manager, setupCommand] = files.has('pnpm-lock.yaml')
    ? ['pnpm', 'pnpm install --frozen-lockfile']
    : files.has('yarn.lock')
      ? [
          'yarn',
          files.has('.yarnrc.yml') ? 'yarn install --immutable' : 'yarn install --frozen-lockfile',
        ]
      : files.has('bun.lock') || files.has('bun.lockb')
        ? ['bun', 'bun install --frozen-lockfile']
        : ['npm', files.has('package-lock.json') ? 'npm ci' : 'npm install --no-package-lock'];
  const verifyCommand = !script
    ? ''
    : script === 'test' && manager !== 'bun'
      ? `${manager} test`
      : `${manager} run ${script}`;
  return { setupCommand, verifyCommand };
}

/** Suggests how to install and check a repository. Empty strings mean nothing was recognised. */
export function detectProjectCommands(root: string): ProjectCommands {
  let files: Set<string>;
  try {
    files = new Set(fs.readdirSync(root));
  } catch {
    return { setupCommand: '', verifyCommand: '' };
  }
  const only = (verifyCommand: string) => ({ setupCommand: '', verifyCommand });
  const node = files.has('package.json') ? nodeCommands(root, files) : undefined;
  if (node?.verifyCommand) return node;
  if (files.has('Cargo.toml')) return only('cargo test');
  if (files.has('go.mod')) return only('go test ./...');
  if ([...files].some((file) => /\.(sln|slnx|csproj|fsproj)$/i.test(file)))
    return only('dotnet test');
  const wrapper = (unix: string, windows: string) =>
    process.platform === 'win32' ? windows : `./${unix}`;
  if (files.has('gradlew')) return only(`${wrapper('gradlew', 'gradlew.bat')} test`);
  if (files.has('mvnw')) return only(`${wrapper('mvnw', 'mvnw.cmd')} test`);
  if (files.has('pom.xml')) return only('mvn test');
  if (
    files.has('pytest.ini') ||
    files.has('conftest.py') ||
    /\bpytest\b/.test(read(path.join(root, 'pyproject.toml')))
  )
    return only('python -m pytest');
  if (/^test:/m.test(read(path.join(root, 'Makefile')))) return only('make test');
  return node ?? only('');
}
