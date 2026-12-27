import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parse } from '@babel/parser';

function changedFiles(base) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
  let start = 'HEAD';
  if (base !== undefined || spawnSync('git', ['show-ref', '--verify', '--quiet', 'refs/remotes/origin/next']).status === 0) {
    start = git('merge-base', 'HEAD', '--', base ?? 'origin/next').trim();
  }
  // Diffing against a commit includes staged and unstaged edits. Keep both sides of renames.
  const tracked = git('diff', '--no-renames', '--name-only', '-z', start, '--');
  const added = git('ls-files', '--others', '--exclude-standard', '-z');
  return (tracked + added).split('\0').filter(Boolean);
}

function dependencies(file, source) {
  const paths = new Set();
  function visit(node, parent) {
    const dynamic = node.callee?.type === 'Import';
    const url = node.type === 'NewExpression' && node.callee.name === 'URL';
    const specifier = node.source ?? (dynamic || url ? node.arguments[0] : null);
    const path = specifier?.type === 'TemplateLiteral' && !specifier.expressions.length
      ? specifier.quasis[0].value.cooked : specifier?.value;
    if (dynamic && !path && !specifier?.quasis?.[0].value.raw.startsWith('data:')) {
      throw new Error('computed import in ' + file);
    }
    if (typeof path === 'string' && /^\.\.?\/.*\.m?js$/.test(path)) {
      const target = join(dirname(file), path);
      if (!target.startsWith('public/') && !target.startsWith('shells/')) paths.add(target);
    }
    // Child processes and source checks use filenames instead of imports.
    if (file.startsWith('test/') && node.type === 'StringLiteral' && parent?.key !== node) {
      const entry = node.value.match(/^(?:\.\.?\/)*(server|cli)\.js$/);
      if (entry) paths.add(entry[1] + '.js');
      if (node.value === '../lib') paths.add('lib/');
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) child.forEach(item => item?.type && visit(item, node));
      else if (child?.type) visit(child, node);
    }
  }
  visit(parse(source, { sourceType: 'module' }).program);
  return paths;
}

export function selectTests(changes, tests, read = readFileSync) {
  const code = changes.filter(file => file !== 'AGENTS.md');
  if (!code.length) return { files: [] };
  const unknown = code.find(file => !/^(?:(?:lib|storage)\/.+\.js|server\.js|cli\.js|test\/[^/]+\.test\.js)$/.test(file));
  if (unknown) return { full: unknown };

  const graph = new Map();
  const covered = new Set();
  const files = tests.filter(test => {
    const seen = new Set([test]);
    for (const file of seen) {
      if (file === 'lib/') continue;
      if (!graph.has(file)) graph.set(file, dependencies(file, read(file, 'utf8')));
      for (const dep of graph.get(file)) seen.add(dep);
    }
    const hits = code.filter(file => seen.has(file));
    for (const file of hits) covered.add(file);
    return hits.length || (seen.has('lib/') && code.some(file => file.startsWith('lib/')));
  });
  const missing = code.find(file => !covered.has(file));
  return missing ? { full: missing } : { files };
}

function main() {
  const { values } = parseArgs({ options: { base: { type: 'string' } } });
  const changes = changedFiles(values.base);
  let selection;
  try {
    const tests = readdirSync('test').filter(name => name.endsWith('.test.js')).map(name => 'test/' + name);
    selection = selectTests(changes, tests);
  } catch (error) {
    selection = { full: error.message };
  }
  let result;
  if (selection.full) {
    console.log('Cannot determine affected tests for %s. Running npm test.', selection.full);
    result = spawnSync('npm', ['test'], { stdio: 'inherit' });
  } else {
    const { files } = selection;
    if (!files.length) return console.log('No affected tests. No source or test changes.');
    console.log('Tests affected by %s (%d files)\n%s', changes.join(', '), files.length, files.join('\n'));
    const concurrency = Math.max(1, Math.min(8, availableParallelism() - 1));
    result = spawnSync(process.execPath, ['--test', '--test-timeout=30000', '--test-concurrency=' + concurrency, ...files], { stdio: 'inherit' });
  }
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
