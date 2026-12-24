// Tests for the Claude Code plugin in plugins/claude-code: that Claude Code can
// find it and the files its rules name, the scripts that load a role's rules, and
// the server that the Captain starts for Sight. e2e/journeys/claude-plugin.spec.mjs
// tests Sight's page.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {inScratch} from './support.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const plugin = join(root, 'plugins/claude-code');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const skills = readdirSync(join(plugin, 'skills'));

test('the marketplace lists the plugin where it is', () => {
  const [entry, ...others] = json(join(root, '.claude-plugin/marketplace.json')).plugins;
  assert.deepEqual(others, []);
  assert.equal(entry.name, json(join(root, entry.source, '.claude-plugin/plugin.json')).name);
});

test('every plugin file that the rules and hooks name exists', () => {
  const sources = [...skills.map(name => [`skills/${name}/SKILL.md`, `skills/${name}`]), ['hooks/hooks.json', '']];
  const named = sources.flatMap(([file, folder]) =>
    [...readFileSync(join(plugin, file), 'utf8').matchAll(/\$\{CLAUDE_(SKILL_DIR|PLUGIN_ROOT)\}\/([\w./-]*\w)/g)]
      .map(([, base, path]) => ({file, path: join(base === 'SKILL_DIR' ? folder : '', path)})));
  assert.ok(named.length > 5, 'Did the pattern go stale?');
  assert.deepEqual(named.filter(({path}) => !existsSync(join(plugin, path))), []);
});

test('the events that the rules name are ready names', () => {
  // Any other name would be the agent's own, which changes no time.
  const ready = new Set([...readFileSync(join(root, 'src/domain/stages/names.rs'), 'utf8').matchAll(/\b(?:event|moment|failure)\("([^"]+)"/g)].map(([, name]) => name));
  const named = ['mate', 'captain'].flatMap(name => [...readFileSync(join(plugin, `skills/${name}/SKILL.md`), 'utf8').matchAll(/`([A-Z][a-z]+(?: [a-z]+)*)`/g)].map(([, event]) => event));
  assert.ok(named.length > 10, 'Did the pattern go stale?');
  assert.deepEqual(named.filter(event => !ready.has(event)), []);
});

test('the plugin leaves nothing to set up', () => {
  // claude.ai can't match a connector with no fixed address to the user's own,
  // so it would show "Finish setup" on the plugin for good.
  const {mcpServers, userConfig} = json(join(plugin, '.claude-plugin/plugin.json'));
  assert.deepEqual({mcpServers, userConfig}, {mcpServers: undefined, userConfig: undefined});
  assert.ok(!existsSync(join(plugin, '.mcp.json')));
});

/** Runs a plugin script in `cwd`, with `home` as the home folder. */
function run(script, args, {cwd, home = '/nonexistent', input = ''}) {
  return spawnSync('/bin/sh', [join(plugin, 'scripts', script), ...args],
    {cwd, input, encoding: 'utf8', timeout: 5000, env: {PATH: process.env.PATH, HOME: home}});
}

/** Calls `check` with a project that has rules for `role`, and with a folder deep inside it. */
function inProject(role, check) {
  inScratch(scratch => {
    // macOS's temporary folder is a symbolic link, which the scripts resolve.
    const project = join(realpathSync(scratch), 'my project'), inside = join(project, 'worktrees/a');
    const rules = join(project, `.claude/oneloop/${role}.md`);
    mkdirSync(inside, {recursive: true});
    mkdirSync(join(project, '.claude/oneloop'), {recursive: true});
    writeFileSync(rules, '## Ship\n\nAsk first.\n');
    check({project, inside, rules});
  });
}

test('project.sh prints the rules of the nearest folder that has them', () => {
  inProject('mate', ({project, inside, rules}) => {
    const found = run('project.sh', ['mate'], {cwd: inside});
    assert.ok(found.stdout.startsWith(`From \`${rules}\`.`), found.stdout);
    assert.ok(found.stdout.endsWith('## Ship\n\nAsk first.\n'));
    assert.equal(run('project.sh', ['--path', 'mate'], {cwd: inside}).stdout, `${rules}\n`);
    // ~/.claude holds the user's own settings, not a project's.
    assert.match(run('project.sh', ['mate'], {cwd: inside, home: project}).stdout, /^None: /);
    assert.match(run('project.sh', ['report'], {cwd: inside}).stdout, /^None: /);
    assert.equal(run('project.sh', ['admin'], {cwd: inside}).status, 1);
  });
});

// Lines of a Claude Code session log, which restore.sh reads.
const typed = (role, args = '') => JSON.stringify({type: 'user', message: {role: 'user',
  content: `<command-message>oneloop:${role}</command-message>\n<command-name>/oneloop:${role}</command-name>\n<command-args>${args}</command-args>`}});
const called = input => JSON.stringify({type: 'assistant', message: {content: [{type: 'tool_use', id: 'toolu_1', name: 'Skill', input}]}});
const loaded = (role, args) => called({skill: `oneloop:${role}`, args});
const result = text => JSON.stringify({type: 'user', message: {content: [{tool_use_id: 'toolu_2', type: 'tool_result', content: text}]}});

/** What the hook adds to a session with this log. */
function restore(source, log, {cwd = tmpdir()} = {}) {
  return inScratch(scratch => {
    const transcript = join(scratch, 'session.jsonl');
    writeFileSync(transcript, log.join('\n') + '\n');
    const {status, stdout, stderr} = run('restore.sh', [], {cwd, input: JSON.stringify({transcript_path: transcript, cwd, source})});
    assert.equal(status, 0, stderr);
    assert.equal(stderr, '');
    return stdout;
  });
}

test('after compaction a session gets its own role back', () => {
  for (const [name, log, role, details] of [
    ['a typed Captain', [typed('captain')], 'captain', []],
    ['a mate from its brief', [loaded('mate', 'APP-7 execute Talk to the Captain, /oneloop:captain')], 'mate, execute mode', ['$0 is APP-7, $1 is execute']],
    ['a mate whose call gives the arguments first', [called({args: 'APP-7 execute Quote "skill":"oneloop:captain"', skill: 'oneloop:mate'})], 'mate, execute mode', ['$0 is APP-7, $1 is execute']],
    ['a mate that changed its mode', [typed('mate', 'APP-7 plan Refunds'), loaded('mate', 'APP-7 execute')], 'mate, execute mode', ['$0 is APP-7, $1 is execute']],
    ['a mate with no mode', [typed('mate', 'APP-7')], 'mate, plan mode', ['$1 is plan']],
    ['a role that a file only quotes', [typed('mate', 'APP-7 plan'), result(typed('captain'))], 'mate, plan mode', []],
  ]) {
    const printed = restore('compact', log);
    assert.ok(printed.startsWith(`Your oneloop role: ${role}.`), `${name}: ${printed}`);
    for (const detail of details) assert.ok(printed.includes(detail), `${name}: ${printed}`);
    const [, rules] = printed.match(/^- (.+\/SKILL\.md)$/m);
    assert.equal(rules, join(plugin, `skills/${role.split(',')[0]}/SKILL.md`), name);
  }
});

test('after compaction a session is told where the project\'s rules are', () => {
  inProject('captain', ({inside, rules}) => {
    assert.ok(restore('compact', [typed('captain')], {cwd: inside}).includes(`- ${rules}: `));
    assert.ok(!restore('compact', [typed('mate', 'APP-7 plan')], {cwd: inside}).includes(rules));
  });
});

test('a resumed Captain is told to start again what ended, and nobody else is told anything', () => {
  assert.match(restore('resume', [typed('captain')]), /start it again.*open Sight again/);
  assert.equal(restore('resume', [typed('mate', 'APP-7 plan')]), '');
  for (const source of ['compact', 'resume']) assert.equal(restore(source, [result(typed('captain'))]), '', source);
});

test('Sight\'s server starts again on the address that an open page uses', {timeout: 30_000}, async t => {
  const scratchpad = mkdtempSync(join(tmpdir(), 'oneloop sight '));
  const folder = join(scratchpad, 'sight'), skill = join(plugin, 'skills/sight');
  let server;
  const stop = async () => { if (server?.exitCode === null && !server.signalCode) { server.kill(); await once(server, 'exit'); } };
  t.after(async () => { await stop(); rmSync(scratchpad, {recursive: true, force: true}); });
  mkdirSync(folder);
  writeFileSync(join(folder, 'sight.jsonl'), '{"group": "running", "title": "Refunds"}\n');
  // The command exactly as the Captain reads it.
  const [, step] = readFileSync(join(skill, 'SKILL.md'), 'utf8').match(/```sh\n([\s\S]*?)```/);
  const command = step.replace('<your scratchpad>', scratchpad);
  assert.notEqual(command, step);

  /** Starts the server and returns the address of the last line it wrote, once there are `starts` lines. */
  const start = async starts => {
    server = spawn('/bin/sh', ['-c', command], {env: {...process.env, CLAUDE_SKILL_DIR: skill}, stdio: 'ignore'});
    for (;;) {
      const lines = existsSync(join(folder, 'address')) ? readFileSync(join(folder, 'address'), 'utf8').split('\n').slice(0, -1) : [];
      if (lines.length === starts) return `http://127.0.0.1:${lines.at(-1).match(/ port (\d+) /)[1]}`;
      assert.equal(server.exitCode, null, 'the server ended');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const address = await start(1);
  for (const file of ['page.html', 'sight.html', 'sight.jsonl']) {
    const response = await fetch(`${address}/${file}`);
    assert.equal(response.status, 200, file);
    assert.ok(response.headers.get('last-modified'), 'the page shows when the cards last changed');
    await response.arrayBuffer();
  }
  await stop();
  assert.equal(await start(2), address);
});
