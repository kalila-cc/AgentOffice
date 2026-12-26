// Build a standalone Windows folder. The bridge must remain directly accessible to system Node.
const fs = require('node:fs'),
  path = require('node:path'),
  ResEdit = require('resedit');
const { version, dependencies } = require('./package.json');
const root = __dirname,
  bin = path.dirname(require('electron'));
const out = path.resolve(process.env.AGENTOFFICE_OUTPUT || path.join(root, 'release'), 'AgentOffice');
const app = path.join(out, 'resources', 'app');
const live = require('./bridge/live.cjs');
if (live.revision() !== live.published()) throw Error('MCP 文件有改动，请先运行 npm run mcp:publish 并测试。');
if (process.platform !== 'win32') throw new Error('Please run on Windows');
function copy(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}
function buildExe() {
  const exe = ResEdit.NtExecutable.from(fs.readFileSync(path.join(bin, 'electron.exe')), { ignoreCert: true });
  const resources = ResEdit.NtExecutableResource.from(exe);
  const icon = ResEdit.Data.RawIconItem.from(fs.readFileSync(path.join(root, 'icon.png')), 256, 256, 32);
  for (const g of ResEdit.Resource.IconGroupEntry.fromEntries(resources.entries)) {
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(resources.entries, g.id, g.lang, [icon]);
  }
  for (const v of ResEdit.Resource.VersionInfo.fromEntries(resources.entries)) {
    // Update the numeric Windows resource as well as the localized display strings.
    v.setFileVersion(version + '.0');
    v.setProductVersion(version + '.0');
    for (const locale of v.getAllLanguagesForStringValues()) {
      v.setStringValues(locale, {
        CompanyName: 'AgentOffice',
        FileDescription: 'AgentOffice',
        InternalName: 'AgentOffice',
        OriginalFilename: 'AgentOffice.exe',
        ProductName: 'AgentOffice',
        ProductVersion: version,
        FileVersion: version,
      });
    }
    v.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(exe);
  fs.writeFileSync(path.join(out, 'AgentOffice.exe'), Buffer.from(exe.generate()));
}
fs.mkdirSync(app, { recursive: true });
if (!process.argv.includes('--app-only')) {
  for (const entry of fs.readdirSync(bin, { withFileTypes: true })) {
    if (entry.isFile() && entry.name !== 'electron.exe')
      copy(path.join(bin, entry.name), path.join(out, entry.name));
  }
  for (const locale of ['zh-CN', 'zh-TW', 'en-US'])
    copy(path.join(bin, 'locales', locale + '.pak'), path.join(out, 'locales', locale + '.pak'));
  buildExe();
}
for (const file of ['package.json', 'demo.cjs', 'main.cjs', 'preload.cjs', 'icon.png'])
  copy(path.join(root, file), path.join(app, file));
// The connection check locates Codex, but the viewer never runs tasks or queues.
copy(path.join(root, 'runner/codex.cjs'), path.join(app, 'runner/codex.cjs'));
for (const folder of ['core', 'bridge']) {
  for (const file of fs.readdirSync(path.join(root, folder)).filter((f) => /\.(cjs|schema\.json)$/.test(f)))
    copy(path.join(root, folder, file), path.join(app, folder, file));
}
// Publish the marker last, after all implementation files are in place.
const installed = require(path.join(app, 'bridge/live.cjs'));
if (installed.revision() !== live.published()) throw Error('MCP 文件复制不完整');
live.writeMarker(path.join(app, 'bridge/release.sha256'), live.published());
fs.cpSync(path.join(root, 'dist'), path.join(app, 'dist'), { recursive: true });
for (const doc of ['README.md', 'README.ai.md']) copy(path.join(root, doc), path.join(out, doc));
for (const image of ['team.png', 'team-dark.png', 'board.png', 'appearance.png']) {
  const source = path.join(root, 'docs', image);
  if (fs.existsSync(source)) copy(source, path.join(out, 'docs', image));
}
for (const pkg of [
  ...Object.keys(dependencies),
  'react-is',
  'scheduler',
  'motion-utils',
  'motion-dom',
  'tslib',
]) {
  const dir = path.join(root, 'node_modules', pkg);
  if (!fs.existsSync(dir)) continue;
  for (const file of fs.readdirSync(dir).filter((n) => /^licen[sc]e|^ofl/i.test(n)))
    copy(path.join(dir, file), path.join(out, 'licenses', pkg.replaceAll('/', '-') + '-' + file + '.txt'));
}
console.log('Windows build:', out);
