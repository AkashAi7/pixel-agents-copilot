const esbuild = require('esbuild');
const { createHash } = require('node:crypto');
const fs = require('fs');
const path = require('path');

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

// Bundle the standalone MIT-licensed board modules, not the Docker services.
async function buildAgensh() {
  const revision = 'b1b4a11e67d5dae759240b56c2babbbbf1344f73';
  const files = {
    LICENSE: 'c2cfccb812fe482101a8f04597dfc5a9991a6b2748266c47ac91b6a5aae15383',
    'core/board-service/shared_lessons.py':
      '19cf790e820c4fe8061f2086bc6f622bcc74f4c696413ac8deea57f1dd6ec562',
    'core/board-service/verifier.py':
      '91e7918f9e5c2f524b7d5dd4e23c71bfb333630a91494b63c1c8684c1f0a4b40',
  };
  const directory = path.join(__dirname, 'dist', 'agensh');
  fs.mkdirSync(directory, { recursive: true });
  const hash = (data) => createHash('sha256').update(data).digest('hex');
  await Promise.all(
    Object.entries(files).map(async ([file, digest]) => {
      const target = path.join(directory, path.basename(file));
      if (fs.existsSync(target) && hash(fs.readFileSync(target)) === digest) return;
      const response = await fetch(
        `https://raw.githubusercontent.com/microsoft/Agensh/${revision}/${file}`,
        { signal: AbortSignal.timeout(30000) },
      );
      if (!response.ok) throw new Error(`Agensh ${file}: HTTP ${response.status}`);
      const data = Buffer.from(await response.arrayBuffer());
      if (hash(data) !== digest) throw new Error(`Agensh checksum mismatch: ${file}`);
      fs.writeFileSync(target, data);
    }),
  );
  fs.copyFileSync(
    path.join(__dirname, 'src', 'factory', 'board.py'),
    path.join(directory, 'board.py'),
  );
}

/**
 * Copy assets folder to dist/assets
 */
function copyAssets() {
  const srcDir = path.join(__dirname, 'webview-ui', 'public', 'assets');
  const dstDir = path.join(__dirname, 'dist', 'assets');

  if (fs.existsSync(srcDir)) {
    // Remove existing dist/assets if present
    if (fs.existsSync(dstDir)) {
      fs.rmSync(dstDir, { recursive: true });
    }

    // Copy recursively
    fs.cpSync(srcDir, dstDir, { recursive: true });
    console.log('✓ Copied assets/ → dist/assets/');
  } else {
    console.log('ℹ️  assets/ folder not found (optional)');
  }
}

/**
 * Bundle hook scripts (TypeScript) to dist/hooks via esbuild.
 * Produces a self-contained CJS file with shebang for Claude Code to execute.
 */
function buildHooks() {
  const entry = path.join(
    __dirname,
    'server',
    'src',
    'providers',
    'file',
    'hooks',
    'claude-hook.ts',
  );
  if (!fs.existsSync(entry)) return;
  require('esbuild').buildSync({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    target: 'node18',
    format: 'cjs',
    outdir: path.join(__dirname, 'dist', 'hooks'),
    banner: { js: '#!/usr/bin/env node' },
  });
  console.log('✓ Built hooks/ → dist/hooks/');
}

/**
 * @type {import('esbuild').Plugin}
 */
const esbuildProblemMatcherPlugin = {
  name: 'esbuild-problem-matcher',

  setup(build) {
    build.onStart(() => {
      console.log('[watch] build started');
    });
    build.onEnd((result) => {
      result.errors.forEach(({ text, location }) => {
        console.error(`✘ [ERROR] ${text}`);
        console.error(`    ${location.file}:${location.line}:${location.column}:`);
      });
      console.log('[watch] build finished');
    });
  },
};

async function main() {
  await buildAgensh();
  const ctx = await esbuild.context({
    entryPoints: ['src/extension.ts'],
    bundle: true,
    format: 'cjs',
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: 'node',
    outfile: 'dist/extension.js',
    external: ['vscode'],
    logLevel: 'silent',
    plugins: [
      /* add to the end of plugins array */
      esbuildProblemMatcherPlugin,
    ],
  });
  if (watch) {
    await ctx.watch();
  } else {
    await ctx.rebuild();
    await ctx.dispose();
    // Copy assets and hooks after build
    copyAssets();
    buildHooks();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
