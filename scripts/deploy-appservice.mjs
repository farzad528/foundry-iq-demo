// Builds, validates and packages Foundry IQ Demo Studio for Azure App Service (Linux, Node 26), then zip-deploys it with
// the operator's own Azure CLI sign-in: az webapp deploy authenticates with Microsoft Entra, so no publishing credentials,
// service principal or secret is needed. Provisioning, the managed identity, role assignments and app settings are one-time
// owner steps (docs/OPERATIONS.md, "Azure App Service"); this script only deploys code.
//
//   node scripts/deploy-appservice.mjs --resource-group <rg> --name <app> [--subscription <id or name>]
//     [--bundle-file <packed STUDIO_PRIVATE_BUNDLE file>] [--skip-build] [--sample-only] [--package <zip path>]
//   node scripts/deploy-appservice.mjs --package <zip path>      build and package only; no Azure calls
//   node scripts/deploy-appservice.mjs --resource-group <rg> --name <app> [--subscription <id>] --redeploy <kept zip>
//     quick rollback: redeploys a package kept from an earlier release as-is (no build), then waits until /api/health
//     reports that package's build
//
// Every deployment waits until /api/health reports the commit and build time of the package it deployed.
//
// The private build inputs (the STUDIO_PRIVATE_* paths in .env.local, STUDIO_PRIVATE_BUNDLE, or --bundle-file) are compiled
// into the server bundle on this machine, as for Vercel. The package therefore holds private bindings: keep it outside Git.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(ROOT, 'dist', 'vercel');
// Only what scripts/serve.mjs needs at runtime: the headers file, the server bundle and the public files.
const RUNTIME_PATHS = ['vercel.json', 'server', 'public'];
export const STARTUP_COMMAND = 'node scripts/serve.mjs';
export const APP_PACKAGE = Object.freeze({ name: 'foundry-iq-demo-studio', version: '1.0.0', private: true, type: 'module',
  engines: { node: '26.x' }, scripts: { start: STARTUP_COMMAND } });
const USAGE = 'Usage: node scripts/deploy-appservice.mjs --resource-group <rg> --name <app> [--subscription <id>] [--bundle-file <file>] '
  + '[--skip-build] [--sample-only] [--package <zip>], or --resource-group <rg> --name <app> [--subscription <id>] --redeploy <kept zip>';

const fail = message => { throw new Error(message); };

/** Parses and validates the command line; names are checked so they can be passed to the Azure CLI safely. */
export function parseArgs(argv) {
  const options = { skipBuild: false, sampleOnly: false };
  const values = { '--resource-group': 'resourceGroup', '-g': 'resourceGroup', '--name': 'name', '-n': 'name',
    '--subscription': 'subscription', '--bundle-file': 'bundleFile', '--package': 'package', '--redeploy': 'redeploy' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--skip-build') options.skipBuild = true;
    else if (arg === '--sample-only') options.sampleOnly = true;
    else if (values[arg]) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('-')) fail(`${arg} needs a value. ${USAGE}`);
      options[values[arg]] = value;
      i += 1;
    } else fail(`Unknown argument ${arg}. ${USAGE}`);
  }
  if (!!options.resourceGroup !== !!options.name) fail(`--resource-group and --name go together. ${USAGE}`);
  if (options.redeploy && (!options.name || options.package || options.bundleFile || options.skipBuild || options.sampleOnly)) {
    fail(`--redeploy deploys a kept package as-is: pass it with --resource-group and --name only (and optionally --subscription). ${USAGE}`);
  }
  if (!options.name && !options.package) fail(`Pass --resource-group and --name to deploy, or --package to package only. ${USAGE}`);
  if (options.resourceGroup && !/^[\w.()-]{1,90}$/.test(options.resourceGroup)) fail('--resource-group is not a valid resource group name.');
  if (options.name && !/^[A-Za-z0-9][A-Za-z0-9-]{0,58}[A-Za-z0-9]$/.test(options.name)) fail('--name is not a valid App Service name.');
  if (options.subscription && !/^[\w .()-]{1,64}$/.test(options.subscription)) fail('--subscription is not a valid subscription ID or name.');
  const flags = { bundleFile: 'bundle-file', package: 'package', redeploy: 'redeploy' };
  for (const key of Object.keys(flags)) if (options[key] && /["%!^&|<>\r\n]/.test(options[key])) fail(`--${flags[key]} contains unsupported characters.`);
  if (options.package && !packagePathAllowed(options.package)) fail('--package must be outside the repository (or under dist/), because the package holds private bindings.');
  return options;
}

/** The package holds the private server bundle, so it may only be written outside the checkout or under the ignored dist/. */
export function packagePathAllowed(path, root = ROOT) {
  const fromRoot = relative(resolve(root), resolve(path));
  return fromRoot.startsWith('..') || isAbsolute(fromRoot) || fromRoot.split(/[\\/]/)[0] === 'dist';
}

const listFiles = (dir, prefix = '') => readdirSync(join(dir, prefix)).sort().flatMap(name => {
  const path = prefix ? `${prefix}/${name}` : name;
  return statSync(join(dir, path)).isDirectory() ? listFiles(dir, path) : [path];
});

/** App Service package entries: a minimal package.json, the web server and the built runtime files from dist/vercel. */
export function packageEntries(root = ROOT) {
  const dist = join(root, 'dist', 'vercel');
  if (!existsSync(join(dist, 'server', 'app.mjs'))) fail('dist/vercel is missing. Build first (npm run build).');
  return [
    { name: 'package.json', data: Buffer.from(`${JSON.stringify(APP_PACKAGE, null, 2)}\n`) },
    { name: 'scripts/serve.mjs', data: readFileSync(join(root, 'scripts', 'serve.mjs')) },
    ...RUNTIME_PATHS.flatMap(path => statSync(join(dist, path)).isDirectory() ? listFiles(dist, path) : [path])
      .map(path => ({ name: `dist/vercel/${path}`, data: readFileSync(join(dist, path)) })),
  ];
}

/**
 * The ZIP (MS-DOS) date and time for an instant, in UTC at two-second resolution. Entries are stamped with the build time:
 * App Service's deployment sync skips a file whose size and timestamp match the deployed copy, so a fixed date would keep
 * stale files that changed without changing size. The same build still gives an identical package.
 */
export function dosDateTime(instant) {
  const at = new Date(instant);
  if (Number.isNaN(at.getTime()) || at.getUTCFullYear() < 1980 || at.getUTCFullYear() > 2107) fail('The package time must be a date from 1980 to 2107.');
  return {
    date: ((at.getUTCFullYear() - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
    time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2),
  };
}

/** Minimal deflate ZIP with forward-slash names and Unix file modes, which App Service's Linux extraction expects. */
export function zipArchive(entries, modified = '1980-01-01T00:00:00Z') {
  const { date, time } = dosDateTime(modified);
  const locals = [];
  const centrals = [];
  let offset = 0;
  if (entries.length >= 0xffff) fail('Too many files for a ZIP package.');
  for (const { name, data } of entries) {
    if (!name || name.startsWith('/') || name.includes('\\') || name.split('/').includes('..')) fail(`Invalid package path ${name}.`);
    const nameBytes = Buffer.from(name, 'utf8');
    const compressed = deflateRawSync(data);
    const crc = crc32(data);
    if (data.length >= 0xffffffff || offset + 30 + nameBytes.length + compressed.length >= 0xffffffff) fail('The package is too large for ZIP32.');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // made by Unix, so the external attributes carry a file mode
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(((0o100644 << 16) >>> 0), 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, compressed);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + compressed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** Reads a ZIP package (stored or deflated entries) into a name → contents map, from its central directory. */
export function readArchive(archive) {
  let end = archive.length - 22;
  while (end >= 0 && archive.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) fail('The package is not a ZIP file.');
  const files = new Map();
  let at = archive.readUInt32LE(end + 16);
  for (let i = 0; i < archive.readUInt16LE(end + 10); i += 1) {
    if (archive.readUInt32LE(at) !== 0x02014b50) fail('The package ZIP directory is damaged.');
    const method = archive.readUInt16LE(at + 10), size = archive.readUInt32LE(at + 20), nameLength = archive.readUInt16LE(at + 28);
    const name = archive.toString('utf8', at + 46, at + 46 + nameLength);
    const local = archive.readUInt32LE(at + 42);
    const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
    const raw = archive.subarray(start, start + size);
    if (method !== 0 && method !== 8) fail(`Unsupported compression in ${name}.`);
    files.set(name, method === 8 ? inflateRawSync(raw) : raw);
    at += 46 + nameLength + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
  }
  return files;
}

/** The build identity a Studio App Service package carries, or a failure if the file isn't such a package. */
export function packageBuild(archive) {
  const files = readArchive(archive);
  for (const name of ['package.json', 'scripts/serve.mjs', 'dist/vercel/server/app.mjs']) {
    if (!files.has(name)) fail(`The package is missing ${name}, so it isn't a Studio App Service package.`);
  }
  const info = files.get('dist/vercel/server/build-info.mjs')?.toString('utf8').match(/^export const build = (\{.*\});\s*$/);
  const build = info ? JSON.parse(info[1]) : null;
  if (!/^[0-9a-f]{40}$/.test(build?.commit ?? '') || Number.isNaN(Date.parse(build?.builtAt))) {
    fail('The package has no build identity (it predates /api/health build reporting), so a redeploy could not be verified. '
      + 'Roll back by checking out that commit and deploying it normally instead.');
  }
  return { commit: build.commit, builtAt: new Date(build.builtAt).toISOString(), ...(build.dirty === true ? { dirty: true } : {}) };
}

/** Whether the built server bundle attests any Live index (a private build) or is the public Sample-only app. */
export async function privateBuild(dist = DIST) {
  const { attestations } = await import(pathToFileURL(join(dist, 'server', 'private-data.mjs')).href);
  return Array.isArray(attestations?.entries) && attestations.entries.length > 0;
}

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { cwd: ROOT, env, stdio: 'inherit' });
  if (result.status !== 0) fail(`${args.at(-1)} failed.`);
}

/** Runs the Azure CLI. On Windows az is a .cmd script, which Node starts only through a shell; arguments are pre-validated. */
function az(args, { capture = false } = {}) {
  const options = { cwd: ROOT, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8' };
  const result = process.platform === 'win32'
    ? spawnSync(`az ${args.map(arg => /^[\w.:/\\=-]+$/.test(arg) ? arg : `"${arg}"`).join(' ')}`, { ...options, shell: true })
    : spawnSync('az', args, options);
  if (result.error || result.status !== 0) fail(`az ${args.slice(0, 2).join(' ')} failed. Sign in with az login and check your access to the web app.`);
  return result.stdout;
}

async function main(options) {
  if (options.redeploy) return redeploy(options);
  if (!options.skipBuild) {
    const bundle = options.bundleFile ? readFileSync(options.bundleFile, 'utf8').trim() : process.env.STUDIO_PRIVATE_BUNDLE;
    if (bundle) {
      process.stdout.write('Building from the packed private bundle (scripts/vercel-build.mjs).\n');
      const env = { ...process.env, STUDIO_PRIVATE_BUNDLE: bundle };
      for (const name of Object.keys(env)) if (name.startsWith('VERCEL')) delete env[name];
      run(process.execPath, [join('scripts', 'vercel-build.mjs')], env);
    } else {
      process.stdout.write('Building with the private inputs in .env.local, if any (npm run build).\n');
      run(process.execPath, ['--env-file-if-exists=.env.local', join('scripts', 'build-vercel.mjs')]);
    }
  }
  run(process.execPath, [join('scripts', 'validate-artifact.mjs')]);
  if (!await privateBuild() && !options.sampleOnly) {
    fail('This build is the public Sample-only app (no private inputs), so Live and industries would be missing. '
      + 'Set the private inputs (see docs/OPERATIONS.md) or pass --sample-only to deploy it anyway.');
  }
  const { build } = await import(pathToFileURL(join(DIST, 'server', 'build-info.mjs')).href);
  const archive = zipArchive(packageEntries(), build.builtAt);
  const temporary = options.package ? null : mkdtempSync(join(tmpdir(), 'studio-appservice-'));
  const target = options.package ? resolve(options.package) : join(temporary, 'studio-appservice.zip');
  // The package holds the private server bundle: remove it even if the operator interrupts the deployment.
  const interrupted = () => { if (temporary) rmSync(temporary, { recursive: true, force: true }); process.exit(130); };
  process.once('SIGINT', interrupted);
  try {
    writeFileSync(target, archive, { mode: 0o600 });
    process.stdout.write(`Packaged ${(archive.length / 1048576).toFixed(1)} MB${options.package ? ` at ${target}` : ''}. Startup command: ${STARTUP_COMMAND}\n`);
    if (!options.name) return;
    await deploy(options, target, build);
  } finally {
    process.removeListener('SIGINT', interrupted);
    if (temporary) rmSync(temporary, { recursive: true, force: true });
  }
}

const describeBuild = build => `commit ${build.commit}${build.dirty ? ' with uncommitted changes' : ''}, built ${build.builtAt}`;

/** Zip-deploys one package, then waits until /api/health reports that package's build (not the previous one still running). */
async function deploy(options, target, build) {
  const scope = options.subscription ? ['--subscription', options.subscription] : [];
  process.stdout.write(`Deploying ${describeBuild(build)} to App Service ${options.name} with your Azure CLI sign-in (az webapp deploy).\n`);
  // The CLI's startup tracking can wait indefinitely on Linux; this script checks /api/health itself instead.
  az(['webapp', 'deploy', '--resource-group', options.resourceGroup, '--name', options.name, '--src-path', target,
    '--type', 'zip', '--clean', 'true', '--restart', 'true', '--track-status', 'false', '--only-show-errors', ...scope]);
  const host = az(['webapp', 'show', '--resource-group', options.resourceGroup, '--name', options.name,
    '--query', 'defaultHostName', '--output', 'tsv', '--only-show-errors', ...scope], { capture: true }).trim();
  process.stdout.write(`Deployed. Waiting for https://${host}/api/health to report this build …\n`);
  const health = await waitForHealth(`https://${host}`, { expectBuild: build });
  process.stdout.write(`Healthy and serving ${describeBuild(health.build)}: live ${health.live}${health.searchAuth ? ` (${health.searchAuth})` : ''}${health.industryGraph ? `, industry graph ${health.industryGraph}` : ''}${
    health.rateLimit ? `, rate limit ${health.rateLimit.requestsPerMinute}/min` : ''}. Run the validation checklist in docs/OPERATIONS.md.\n`);
}

/** Quick rollback: redeploys a package kept from an earlier release exactly as it was built, with no build step. */
async function redeploy(options) {
  const target = resolve(options.redeploy);
  if (!existsSync(target)) fail('The --redeploy package was not found.');
  const build = packageBuild(readFileSync(target));
  process.stdout.write(`Redeploying the kept package (${describeBuild(build)}) without building.\n`);
  await deploy(options, target, build);
}

const sameBuild = (reported, expected) => reported?.commit === expected.commit && reported?.builtAt === expected.builtAt;

/**
 * Polls /api/health until the new deployment answers (a restart takes about a minute on B1), or fails after the deadline.
 * With expectBuild, only a health response reporting that commit and build time counts, so the previous build still
 * answering during the restart isn't mistaken for success.
 */
export async function waitForHealth(origin, { fetchImpl = fetch, attempts = 30, intervalMs = 10000, expectBuild,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  let serving;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(`${origin}/api/health`, { signal: AbortSignal.timeout(30000) });
      const body = response.ok ? await response.json() : null;
      if (body?.status === 'ok' && (!expectBuild || sameBuild(body.build, expectBuild))) return body;
      if (body?.status === 'ok') serving = body.build || {};
    } catch { /* the site is still restarting */ }
    if (attempt < attempts) await sleep(intervalMs);
  }
  if (serving) fail(`${origin}/api/health still reports ${serving.commit ? describeBuild(serving) : 'no build identity'}, not ${describeBuild(expectBuild)}. Check the log stream: az webapp log tail.`);
  fail(`${origin}/api/health did not answer after the deployment. Check the log stream: az webapp log tail.`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(parseArgs(process.argv.slice(2)));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
