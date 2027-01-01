'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');

const HOST = 'https://genzcloud.site';
const CLI_INSTALL = 'https://docs.genzcloud.site/cli/install/index.html';
const DOCS = 'https://docs.genzcloud.site/';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_OUTPUT = 2 * 1024 * 1024;

class CliError extends Error {
  constructor(code, message) { super(message); this.name = 'GenzcloudCliError'; this.code = code; }
}
function fail(code, message) { throw new CliError(code, message); }
function validateId(value) {
  if (typeof value !== 'string' || !UUID.test(value)) fail('INVALID_ID', 'Invalid GENZCLOUD resource ID.');
  return value;
}
function validateZip(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || !/\.zip$/i.test(value) ||
      /[\x00-\x1f\x7f]/.test(value)) {
    fail('INVALID_ZIP', 'Select an absolute local .zip file path.');
  }
  return value;
}
function clean(value, max = 1000) {
  return String(value ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '').slice(0, max);
}
function safeLabel(value, fallback) {
  const label = clean(value, 160).replace(/[\r\n\t]/g, ' ').trim();
  return label || fallback;
}
function commandArgs(command, data = {}) {
  let args;
  switch (command) {
    case 'login': return ['login', '--api-url', HOST];
    case 'health': args = ['health']; break;
    case 'projects': args = ['projects', 'list']; break;
    case 'deployments': args = ['deployments', 'list', '--project', validateId(data.projectId)]; break;
    case 'status': args = ['status', '--project', validateId(data.projectId), '--deployment', validateId(data.deploymentId)]; break;
    case 'logs': args = ['logs', '--project', validateId(data.projectId), '--deployment', validateId(data.deploymentId)]; break;
    case 'deployZip': args = ['deploy', '--project', validateId(data.projectId), '--zip', validateZip(data.zipPath)]; break;
    default: fail('UNKNOWN_COMMAND', 'Unsupported GENZCLOUD command.');
  }
  return [...args, '--api-url', HOST, '--json'];
}
function isWithin(file, root) {
  const relative = path.relative(root, file);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}
function versionSupported(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(value ?? ''));
  return Boolean(match && (Number(match[1]) > 0 || Number(match[2]) > 2 ||
    (Number(match[2]) === 2 && Number(match[3]) >= 1)));
}
function nodeCandidates({ nodePath, env, platform }) {
  if (nodePath) return [nodePath];
  const name = platform === 'win32' ? 'node.exe' : 'node';
  return String(env.PATH || env.Path || '').split(path.delimiter)
    .filter(dir => path.isAbsolute(dir))
    .map(dir => path.join(dir, name));
}
function cliCandidates({ cliPath, env, platform, node }) {
  if (cliPath) return [cliPath];
  const suffix = ['node_modules', '@genzcloud-dev', 'cli', 'cli.mjs'];
  const candidates = [];
  if (platform === 'win32') {
    if (env.APPDATA && path.isAbsolute(env.APPDATA)) candidates.push(path.join(env.APPDATA, 'npm', ...suffix));
    candidates.push(path.join(path.dirname(node), ...suffix));
  } else {
    candidates.push(path.join(path.dirname(node), '..', 'lib', ...suffix));
  }
  // npm's bin directory can be under a user-configured prefix. Never inspect or execute scripts from relative PATH entries.
  for (const dir of String(env.PATH || env.Path || '').split(path.delimiter).filter(d => path.isAbsolute(d))) {
    candidates.push(path.join(dir, ...suffix));
    if (platform !== 'win32') candidates.push(path.join(dir, '..', 'lib', ...suffix));
  }
  return [...new Set(candidates)];
}
async function resolveInstallation({ nodePath = '', cliPath = '', workspaceRoots = [], env = process.env, platform = process.platform } = {}) {
  const roots = [];
  for (const root of workspaceRoots) {
    if (!path.isAbsolute(root)) continue;
    roots.push(path.resolve(root));
    try { roots.push(await fs.realpath(root)); } catch {}
  }
  async function validFile(file) {
    if (typeof file !== 'string' || !path.isAbsolute(file)) return null;
    try {
      const real = await fs.realpath(file);
      if (roots.some(root => isWithin(path.resolve(file), root) || isWithin(real, root))) return null;
      if (!(await fs.stat(real)).isFile()) return null;
      return real;
    } catch { return null; }
  }
  let node;
  for (const candidate of nodeCandidates({ nodePath, env, platform })) {
    node = await validFile(candidate);
    if (node && ['node', 'node.exe'].includes(path.basename(node).toLowerCase())) break;
    node = null;
  }
  if (!node) fail('NODE_NOT_FOUND', 'Install Node.js 22.12+ or configure the local machine Node.js path.');
  for (const candidate of cliCandidates({ cliPath, env, platform, node })) {
    const cli = await validFile(candidate);
    if (!cli || path.basename(cli) !== 'cli.mjs') continue;
    try {
      const metadata = JSON.parse(await fs.readFile(path.join(path.dirname(cli), 'package.json'), 'utf8'));
      if (metadata.name === '@genzcloud-dev/cli' &&
          metadata.bin?.genzcloud === './cli.mjs' &&
          versionSupported(metadata.version)) return { node, cli, version: metadata.version };
    } catch {}
  }
  fail('CLI_NOT_FOUND', 'Install the official GENZCLOUD CLI v0.2.1+ or configure its local machine cli.mjs path.');
}
function normalizeProjects(data) {
  if (!Array.isArray(data)) fail('INVALID_RESPONSE', 'Unexpected project response from GENZCLOUD.');
  return data.map(value => {
    if (!value || typeof value !== 'object') fail('INVALID_RESPONSE', 'Unexpected project response.');
    return {
      id: validateId(value.id), name: safeLabel(value.name, value.id),
      kind: safeLabel(value.kind, 'unknown'), status: safeLabel(value.status, 'unknown')
    };
  });
}
function normalizeDeployments(data, projectId) {
  validateId(projectId);
  if (!Array.isArray(data)) fail('INVALID_RESPONSE', 'Unexpected deployment response from GENZCLOUD.');
  return data.map(value => {
    if (!value || typeof value !== 'object') fail('INVALID_RESPONSE', 'Unexpected deployment response.');
    if (value.projectId && value.projectId !== projectId) fail('INVALID_RESPONSE', 'Deployment belongs to a different project.');
    return {
      id: validateId(value.id), projectId, status: safeLabel(value.status, 'unknown'),
      attempt: Number.isSafeInteger(value.attempt) ? value.attempt : null
    };
  });
}
function runCommand(resolved, command, data = {}, { spawnProcess = spawn, timeoutMs = command === 'deployZip' ? 210000 : 90000, maxOutput = MAX_OUTPUT } = {}) {
  if (command === 'login') fail('INTERACTIVE_LOGIN', 'Sign in via the official CLI terminal.');
  const args = commandArgs(command, data);
  if (!resolved || !path.isAbsolute(resolved.node) || !path.isAbsolute(resolved.cli)) {
    fail('INVALID_INSTALLATION', 'No verified local CLI installation.');
  }
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnProcess(resolved.node, [resolved.cli, ...args], {
        shell: false, cwd: path.dirname(resolved.cli), windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch {
      reject(new CliError('START_FAILED', 'Could not start the installed GENZCLOUD CLI.'));
      return;
    }
    const decoder = new StringDecoder('utf8');
    let stdout = '', stderrSize = 0, outputSize = 0, finished = false;
    function finish(error, result) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(result);
    }
    function stop(code, message) {
      try { child.kill(); } catch {}
      finish(new CliError(code, message));
    }
    const timer = setTimeout(() => stop('TIMEOUT', 'CLI timed out. If a deployment was submitted, check its status; do not immediately retry.'), timeoutMs);
    child.stdout.on('data', chunk => {
      if (finished) return;
      outputSize += chunk.length;
      if (outputSize > maxOutput) return stop('OUTPUT_LIMIT', 'CLI output is too large. Use the dashboard to inspect the result.');
      stdout += decoder.write(chunk);
    });
    child.stderr.on('data', chunk => {
      // Never expose raw stderr because it can include sensitive data from the CLI.
      stderrSize += chunk.length;
      if (!finished && stderrSize > maxOutput) stop('OUTPUT_LIMIT', 'CLI output is too large.');
    });
    child.once('error', () => finish(new CliError('START_FAILED', 'Could not start the installed GENZCLOUD CLI.')));
    child.once('close', code => {
      if (finished) return;
      if (code !== 0) {
        finish(new CliError('CLI_FAILED', 'GENZCLOUD CLI rejected this request. Check your signed-in session, developer approval, quotas and platform status.'));
        return;
      }
      try { finish(null, JSON.parse(stdout + decoder.end())); }
      catch { finish(new CliError('INVALID_RESPONSE', 'GENZCLOUD CLI returned invalid JSON.')); }
    });
  });
}
module.exports = { HOST, CLI_INSTALL, DOCS, UUID, CliError, validateId, validateZip, clean, safeLabel,
  commandArgs, isWithin, versionSupported, resolveInstallation, normalizeProjects, normalizeDeployments, runCommand };
