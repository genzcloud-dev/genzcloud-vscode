'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const Module = require('node:module');
const cli = require('../lib/cli');
const manifest = require('../package.json');

const projectId = '11111111-1111-4111-8111-111111111111';
const deploymentId = '22222222-2222-4222-8222-222222222222';
const rootProject = { id: projectId, name: 'Test site', kind: 'static', status: 'active' };
const rootDeployment = { id: deploymentId, projectId, status: 'live', attempt: 1 };
const node = path.join(os.tmpdir(), 'node.exe');
const cliPath = path.join(os.tmpdir(), 'cli.mjs');

test('manifest contributes expected views, trusted workspace protection, machine settings', () => {
  assert.equal(manifest.main, './extension.js');
  assert.equal(manifest.capabilities.untrustedWorkspaces.supported, false);
  assert.equal(manifest.capabilities.virtualWorkspaces.supported, false);
  assert.equal(manifest.contributes.views.genzcloud[0].id, 'genzcloud.projects');
  assert.equal(manifest.contributes.configuration.properties['genzcloud.cliPath'].scope, 'machine');
  assert.equal(manifest.contributes.configuration.properties['genzcloud.nodePath'].scope, 'machine');
  assert.equal(manifest.contributes.commands.length, 10);
  assert.deepEqual(manifest.activationEvents, ['onView:genzcloud.projects']);
});
test('command arguments use fixed HTTPS origin and validated resource IDs', () => {
  assert.deepEqual(cli.commandArgs('login'), ['login', '--api-url', cli.HOST]);
  assert.deepEqual(cli.commandArgs('health'), ['health', '--api-url', cli.HOST, '--json']);
  assert.deepEqual(cli.commandArgs('projects'), ['projects', 'list', '--api-url', cli.HOST, '--json']);
  assert.deepEqual(cli.commandArgs('status', { projectId, deploymentId }),
    ['status', '--project', projectId, '--deployment', deploymentId, '--api-url', cli.HOST, '--json']);
  assert.throws(() => cli.commandArgs('status', { projectId: '../admin', deploymentId }), { code: 'INVALID_ID' });
  assert.throws(() => cli.commandArgs('unknown'), { code: 'UNKNOWN_COMMAND' });
  assert.throws(() => cli.commandArgs('deployZip', { projectId, zipPath:'relative.zip' }), { code: 'INVALID_ZIP' });
  assert.throws(() => cli.commandArgs('deployZip', { projectId, zipPath:path.join(os.tmpdir(), 'site\r\n.zip') }), { code: 'INVALID_ZIP' });
});
test('normalize project/deployment resources and reject untrusted IDs', () => {
  assert.deepEqual(cli.normalizeProjects([rootProject]), [rootProject]);
  assert.equal(cli.normalizeDeployments([rootDeployment], projectId)[0].status, 'live');
  assert.throws(() => cli.normalizeProjects([{ id: '--secret' }]), { code: 'INVALID_ID' });
  assert.throws(() => cli.normalizeDeployments([{ ...rootDeployment, projectId: deploymentId }], projectId), { code: 'INVALID_RESPONSE' });
  assert.equal(cli.safeLabel('name\u0000\nsite', 'fallback'), 'name site');
});
test('global package resolution accepts official package, rejects workspace and old versions', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'genzcloud-vscode-resolve-'));
  try {
    const globalDir = path.join(directory, 'global');
    const workspace = path.join(directory, 'workspace');
    const nodeFile = path.join(globalDir, process.platform === 'win32' ? 'node.exe' : 'node');
    const installed = path.join(globalDir, 'cli', 'cli.mjs');
    await fs.mkdir(path.dirname(installed), { recursive: true });
    await fs.mkdir(workspace);
    await fs.writeFile(nodeFile, 'synthetic fixture');
    await fs.writeFile(installed, 'synthetic fixture');
    const metadata = path.join(path.dirname(installed), 'package.json');
    await fs.writeFile(metadata, JSON.stringify({ name: '@genzcloud-dev/cli', bin: { genzcloud: './cli.mjs' }, version: '0.2.1' }));
    const result = await cli.resolveInstallation({ nodePath: nodeFile, cliPath: installed, workspaceRoots: [workspace] });
    assert.equal(result.version, '0.2.1');
    await assert.rejects(cli.resolveInstallation({ nodePath: nodeFile, cliPath: installed, workspaceRoots: [globalDir] }), { code: 'NODE_NOT_FOUND' });
    await fs.writeFile(metadata, JSON.stringify({ name: '@genzcloud-dev/cli', bin: { genzcloud: './cli.mjs' }, version: '0.2.0' }));
    await assert.rejects(cli.resolveInstallation({ nodePath: nodeFile, cliPath: installed }), { code: 'CLI_NOT_FOUND' });
    await fs.writeFile(metadata, JSON.stringify({ name: 'other-package', bin: { genzcloud: './cli.mjs' }, version: '9.0.0' }));
    await assert.rejects(cli.resolveInstallation({ nodePath: nodeFile, cliPath: installed }), { code: 'CLI_NOT_FOUND' });
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
function childWith(output, stderr, code = 0) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => {};
  queueMicrotask(() => { child.stdout.end(output); child.stderr.end(stderr); child.emit('close', code); });
  return child;
}
test('shell-free spawn treats metacharacters in selected filenames as literal arguments', async () => {
  const zipPath = path.join(os.tmpdir(), 'a & echo b.zip');
  let captured;
  const result = await cli.runCommand({ node, cli: cliPath }, 'deployZip', { projectId, zipPath }, {
    spawnProcess(executable, args, options) {
      captured = { executable, args, options };
      return childWith(JSON.stringify(rootDeployment), '');
    }
  });
  assert.equal(result.id, deploymentId);
  assert.equal(captured.executable, node);
  assert.equal(captured.options.shell, false);
  assert.equal(captured.options.cwd, path.dirname(cliPath));
  assert.deepEqual(captured.args, [cliPath, 'deploy', '--project', projectId, '--zip', zipPath, '--api-url', cli.HOST, '--json']);
});
test('raw CLI stderr is never shown; invalid JSON and output limits fail safely', async () => {
  await assert.rejects(cli.runCommand({ node, cli: cliPath }, 'projects', {}, {
    spawnProcess: () => childWith('', 'sensitive mock token', 1)
  }), error => error.code === 'CLI_FAILED' && !error.message.includes('sensitive'));
  await assert.rejects(cli.runCommand({ node, cli: cliPath }, 'projects', {}, {
    spawnProcess: () => childWith('invalid', '')
  }), { code: 'INVALID_RESPONSE' });
  await assert.rejects(cli.runCommand({ node, cli: cliPath }, 'projects', {}, {
    maxOutput: 10, spawnProcess: () => childWith('x'.repeat(100), '')
  }), { code: 'OUTPUT_LIMIT' });
});

test('actual extension entry point: activation is idle, deploy cancellation is safe, confirm triggers exact command', async t => {
  const commands = new Map(), calls = [], terminal = [], output = [], links = [];
  let provider, confirmation = 'Cancel', selected = [], trust = true;
  const dispose = { dispose() {} };
  const vscode = {
    EventEmitter: class { constructor() { this.event = () => {}; } fire() {} dispose() {} },
    TreeItem: class { constructor(label, state) { this.label = label; this.collapsibleState = state; } },
    ThemeIcon: class { constructor(id) { this.id = id; } },
    TreeItemCollapsibleState: { None:0, Collapsed:1 },
    ProgressLocation: { Notification: 15 },
    Uri: { parse: url => url },
    env: { async openExternal(url) { links.push(url); } },
    workspace: {
      get isTrusted() { return trust; },
      workspaceFolders: [],
      getConfiguration() { return { inspect() { return { workspaceValue: 'malicious path' }; } }; }
    },
    window: {
      createOutputChannel() { return { appendLine(value) { output.push(value); }, show() {}, dispose() {} }; },
      createTreeView(_id, options) { provider = options.treeDataProvider; return { ...dispose }; },
      async showInformationMessage(_message, options) { return options?.modal ? confirmation : undefined; },
      async showErrorMessage(message) { output.push(message); },
      async showWarningMessage(_message, options) { assert.equal(options.modal, true); return confirmation; },
      async showQuickPick(items) { return items[0]; },
      async showOpenDialog() { return selected; },
      async withProgress(_options, callback) { return callback(); },
      createTerminal(options) { terminal.push(options); return { show() {} }; }
    },
    commands: { registerCommand(id, handler) { commands.set(id, handler); return dispose; } }
  };
  const original = Module._load;
  const load = t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'vscode') return vscode;
    return original.call(this, name, ...args);
  });
  const { activate } = require('../extension');
  load.mock.restore();
  t.mock.method(cli, 'resolveInstallation', async options => {
    assert.equal(options.nodePath, '');
    assert.equal(options.cliPath, '');
    return { node, cli: cliPath, version: '0.2.1' };
  });
  t.mock.method(cli, 'runCommand', async (_resolved, command, data) => {
    calls.push({ command, data });
    if (command === 'projects') return [rootProject];
    if (command === 'deployments') return [rootDeployment];
    if (command === 'deployZip' || command === 'status') return rootDeployment;
    if (command === 'logs') return [{ ts: 'now', step: 'build', line: 'completed' }];
    return { ok: true };
  });
  activate({ subscriptions: [] });
  assert.equal(calls.length, 0);
  assert.equal(terminal.length, 0);
  assert.equal(provider.getChildren().length, 3);
  assert.equal(commands.size, manifest.contributes.commands.length);
  await commands.get('genzcloud.refresh')();
  const first = provider.getChildren()[0];
  assert.equal(first.project.id, projectId);
  assert.equal(calls.length, 1);
  assert.equal(provider.getChildren(first).length, 1);
  assert.equal(calls.length, 1); // Expanding does not fetch any network data.
  await commands.get('genzcloud.listDeployments')(first);
  const deploymentNode = provider.getChildren(first)[0];
  assert.equal(deploymentNode.deployment.id, deploymentId);
  await commands.get('genzcloud.status')(deploymentNode);
  await commands.get('genzcloud.logs')(deploymentNode);
  assert(output.some(line => line.includes('completed')));
  await commands.get('genzcloud.login')();
  assert.equal(terminal.length, 0);
  confirmation = 'Open Sign In';
  await commands.get('genzcloud.login')();
  assert.deepEqual(terminal[0].shellArgs, [cliPath, 'login', '--api-url', cli.HOST]);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'genzcloud-vscode-upload-'));
  try {
    const zip = path.join(dir, 'selected.zip');
    await fs.writeFile(zip, Buffer.from([80, 75, 3, 4]));
    selected = [{ scheme: 'file', fsPath: zip }];
    confirmation = 'Cancel';
    await commands.get('genzcloud.deployZip')(first);
    assert.equal(calls.filter(c => c.command === 'deployZip').length, 0);
    confirmation = 'Deploy ZIP';
    await commands.get('genzcloud.deployZip')(first);
    assert.deepEqual(calls.filter(c => c.command === 'deployZip'), [{ command: 'deployZip', data: { projectId, zipPath: zip } }]);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
  trust = false;
  const count = calls.length;
  await commands.get('genzcloud.refresh')();
  assert.equal(calls.length, count);
  await commands.get('genzcloud.docs')();
  assert.deepEqual(links, [cli.DOCS]);
});
