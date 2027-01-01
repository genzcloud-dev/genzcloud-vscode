'use strict';
const vscode = require('vscode');
const fs = require('node:fs/promises');
const path = require('node:path');
const cli = require('./lib/cli');

function activate(context) {
  const output = vscode.window.createOutputChannel('GENZCLOUD');
  const changed = new vscode.EventEmitter();
  let projects = null;
  const deployments = new Map();
  let busy = false;

  function action(label, command, icon, data) {
    return { type: 'action', label, command, icon, data };
  }
  const provider = {
    onDidChangeTreeData: changed.event,
    getChildren(node) {
      if (!node) {
        if (projects === null) return [
          action('Sign in with the official CLI', 'genzcloud.login', 'account'),
          action('Refresh projects', 'genzcloud.refresh', 'refresh'),
          action('CLI installation guide', 'genzcloud.installCli', 'book')
        ];
        return projects.length ? projects.map(project => ({ type: 'project', project }))
          : [action('No projects found. Refresh', 'genzcloud.refresh', 'refresh')];
      }
      if (node.type === 'project') {
        const items = deployments.get(node.project.id);
        if (!items) return [action('Load deployments', 'genzcloud.listDeployments', 'list-tree', node)];
        return items.length ? items.map(deployment => ({ type: 'deployment', deployment }))
          : [action('No deployments. Reload', 'genzcloud.listDeployments', 'refresh', node)];
      }
      return [];
    },
    getTreeItem(node) {
      if (node.type === 'action') {
        const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
        item.iconPath = new vscode.ThemeIcon(node.icon);
        item.command = { command: node.command, title: node.label, arguments: node.data ? [node.data] : [] };
        return item;
      }
      if (node.type === 'project') {
        const project = node.project;
        const item = new vscode.TreeItem(project.name, vscode.TreeItemCollapsibleState.Collapsed);
        item.id = 'project:' + project.id;
        item.description = project.kind + ' · ' + project.status;
        item.tooltip = project.id;
        item.iconPath = new vscode.ThemeIcon('project');
        item.contextValue = 'genzcloud-project';
        return item;
      }
      const deployment = node.deployment;
      const label = deployment.attempt !== null ? '#' + deployment.attempt : deployment.id.slice(0, 8);
      const item = new vscode.TreeItem(label + ' · ' + deployment.status, vscode.TreeItemCollapsibleState.None);
      item.id = 'deployment:' + deployment.id;
      item.tooltip = deployment.id;
      item.iconPath = new vscode.ThemeIcon(deployment.status === 'live' ? 'pass' : deployment.status === 'failed' ? 'error' : 'cloud-upload');
      item.contextValue = 'genzcloud-deployment';
      return item;
    }
  };
  const tree = vscode.window.createTreeView('genzcloud.projects', { treeDataProvider: provider, showCollapseAll: true });
  tree.message = 'Developer Beta · Sign in or refresh to begin';
  context.subscriptions.push(output, changed, tree);

  function requireTrust() {
    if (!vscode.workspace.isTrusted) throw new cli.CliError('UNTRUSTED', 'Trust this workspace before using the local CLI.');
  }
  async function installation() {
    requireTrust();
    const settings = vscode.workspace.getConfiguration('genzcloud');
    // Deliberately ignore workspace, folder, language and resource overrides.
    const nodePath = settings.inspect('nodePath')?.globalValue;
    const cliPath = settings.inspect('cliPath')?.globalValue;
    const roots = (vscode.workspace.workspaceFolders || []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath);
    return cli.resolveInstallation({
      nodePath: typeof nodePath === 'string' ? nodePath : '',
      cliPath: typeof cliPath === 'string' ? cliPath : '',
      workspaceRoots: roots
    });
  }
  async function execute(command, data) {
    return cli.runCommand(await installation(), command, data);
  }
  function refreshTree() {
    tree.message = projects === null ? 'Developer Beta · Sign in or refresh to begin' : 'Developer Beta · ' + projects.length + ' projects';
    changed.fire(undefined);
  }
  function showResult(title, value) {
    output.appendLine('\n— ' + title + ' —');
    output.appendLine(cli.clean(JSON.stringify(value, null, 2), 2 * 1024 * 1024));
    output.show(true);
  }
  async function reloadProjects() {
    const list = cli.normalizeProjects(await execute('projects'));
    projects = list;
    deployments.clear();
    refreshTree();
    return list;
  }
  async function loadDeployments(project) {
    const list = cli.normalizeDeployments(await execute('deployments', { projectId: project.id }), project.id);
    deployments.set(project.id, list);
    refreshTree();
    return list;
  }
  async function selectProject(node) {
    const list = projects === null ? await reloadProjects() : projects;
    const candidate = node?.type === 'project' ? node?.project?.id :
      node?.type === 'deployment' ? node?.deployment?.projectId : null;
    const selected = list.find(project => project.id === candidate);
    if (selected) return selected;
    if (list.length === 0) { vscode.window.showInformationMessage('No authorized GENZCLOUD projects found.'); return null; }
    const picked = await vscode.window.showQuickPick(list.map(project => ({
      label: project.name, description: project.kind + ' · ' + project.status, detail: project.id, project
    })), { placeHolder: 'Choose an authorized GENZCLOUD project' });
    return picked?.project || null;
  }
  async function selectDeployment(node) {
    const project = await selectProject(node);
    if (!project) return null;
    const list = deployments.get(project.id) || await loadDeployments(project);
    const candidate = node?.type === 'deployment' ? node?.deployment?.id : null;
    const selected = list.find(deployment => deployment.id === candidate);
    if (selected) return selected;
    if (!list.length) { vscode.window.showInformationMessage('No deployments found for this project.'); return null; }
    const picked = await vscode.window.showQuickPick(list.map(deployment => ({
      label: deployment.status, description: deployment.attempt === null ? '' : '#' + deployment.attempt,
      detail: deployment.id, deployment
    })), { placeHolder: 'Choose a deployment' });
    return picked?.deployment || null;
  }
  async function openLink(url) { await vscode.env.openExternal(vscode.Uri.parse(url)); }
  function register(name, callback, { exclusive = true, needsTrust = true } = {}) {
    context.subscriptions.push(vscode.commands.registerCommand('genzcloud.' + name, async node => {
      if (exclusive && busy) { vscode.window.showInformationMessage('GENZCLOUD is already handling another request.'); return; }
      if (exclusive) busy = true;
      try {
        if (needsTrust) requireTrust();
        return await callback(node);
      } catch (error) {
        const message = error instanceof cli.CliError ? error.message : 'Unexpected GENZCLOUD extension error.';
        output.appendLine(message);
        if (error?.code === 'CLI_NOT_FOUND' || error?.code === 'NODE_NOT_FOUND') {
          const choice = await vscode.window.showErrorMessage(message, 'Installation Guide');
          if (choice === 'Installation Guide') await openLink(cli.CLI_INSTALL);
        } else vscode.window.showErrorMessage(message);
      } finally { if (exclusive) busy = false; }
    }));
  }
  function progress(title, callback) {
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: false }, callback);
  }
  register('refresh', async () => progress('GENZCLOUD: Loading projects', async () => {
    const list = await reloadProjects();
    vscode.window.showInformationMessage('GENZCLOUD: ' + list.length + ' projects loaded.');
  }));
  register('login', async () => {
    const resolved = await installation();
    const choice = await vscode.window.showInformationMessage(
      'Open the official GENZCLOUD CLI sign-in flow? Approve only your own device code at genzcloud.site.',
      { modal: true }, 'Open Sign In');
    if (choice !== 'Open Sign In') return;
    // Direct executable invocation; no shell, no interpolation, and no token access by extension.
    const terminal = vscode.window.createTerminal({ name: 'GENZCLOUD Sign In', shellPath: resolved.node,
      shellArgs: [resolved.cli, ...cli.commandArgs('login')], cwd: path.dirname(resolved.cli) });
    terminal.show();
  });
  register('health', async () => progress('GENZCLOUD: Checking platform health', async () => {
    const result = await execute('health');
    showResult('Platform health', result);
  }));
  register('listDeployments', async node => {
    const project = await selectProject(node);
    if (project) await progress('GENZCLOUD: Loading deployments', async () => {
      const list = await loadDeployments(project);
      vscode.window.showInformationMessage('GENZCLOUD: ' + list.length + ' deployments loaded.');
    });
  });
  register('status', async node => {
    const deployment = await selectDeployment(node);
    if (deployment) await progress('GENZCLOUD: Checking deployment status', async () => {
      showResult('Deployment status', await execute('status', deployment));
    });
  });
  register('logs', async node => {
    const deployment = await selectDeployment(node);
    if (deployment) await progress('GENZCLOUD: Loading deployment logs', async () => {
      const logs = await execute('logs', deployment);
      if (!Array.isArray(logs)) throw new cli.CliError('INVALID_RESPONSE', 'Unexpected build logs.');
      output.appendLine('\n— Deployment logs —');
      for (const entry of logs) output.appendLine(cli.clean(entry?.ts, 80) + ' [' + cli.clean(entry?.step, 80) + '] ' + cli.clean(entry?.line, 12000));
      output.show(true);
    });
  });
  register('deployZip', async node => {
    // Always re-read permitted project list immediately before choosing an upload destination.
    await reloadProjects();
    const project = await selectProject(node);
    if (!project) return;
    const selected = await vscode.window.showOpenDialog({
      canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
      openLabel: 'Select ZIP archive', filters: { ZIP: ['zip'] }
    });
    if (!selected?.length) return;
    if (selected[0].scheme !== 'file') throw new cli.CliError('INVALID_ZIP', 'Select a local ZIP file.');
    const zipPath = cli.validateZip(selected[0].fsPath);
    const info = await fs.stat(zipPath).catch(() => null);
    if (!info?.isFile() || !info.size) throw new cli.CliError('INVALID_ZIP', 'ZIP must be a non-empty file.');
    const confirmation = await vscode.window.showWarningMessage(
      'Deploy "' + cli.safeLabel(path.basename(zipPath), 'ZIP') + '" to "' + project.name + '" on GENZCLOUD?',
      { modal: true, detail: 'Project ID: ' + project.id + '\nLocal file: ' + zipPath +
        '\nSize: ' + (info.size / 1024 / 1024).toFixed(2) + ' MiB\nThis uploads the selected archive and starts a new deployment. Exclude secrets, .git, and node_modules. Developer approval and server limits apply.' },
      'Deploy ZIP');
    if (confirmation !== 'Deploy ZIP') return;
    await progress('GENZCLOUD: Submitting ZIP deployment', async () => {
      const result = await execute('deployZip', { projectId: project.id, zipPath });
      deployments.delete(project.id);
      refreshTree();
      showResult('Deployment submitted', result);
      vscode.window.showInformationMessage('GENZCLOUD: Deployment submitted. Load deployments to check progress.');
    });
  });
  register('docs', () => openLink(cli.DOCS), { exclusive: false, needsTrust: false });
  register('installCli', () => openLink(cli.CLI_INSTALL), { exclusive: false, needsTrust: false });
  register('showOutput', () => output.show(true), { exclusive: false, needsTrust: false });
}
function deactivate() {}
module.exports = { activate, deactivate };
