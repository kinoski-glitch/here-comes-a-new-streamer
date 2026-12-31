// インストーラーを作る(Windows だけ)。使うのは Windows に入っている道具(csc・tar)と git だけ
//   node installer/build.mjs [--node <Node.js の公式の zip を広げたフォルダ>] [--out <出す場所>] [--as <版>]
// --as は、更新を試すための、わざと古い版を作るとき用
// --node を付けないと、いま動いている Node.js を入れた「試し用」になる(Node.js の利用条件の文が入らないので、配らない)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeIcon } from './icon.mjs';

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, '..');
const APP = ['src', 'public', 'games', 'layouts', 'package.json', 'README.md', 'docs/setup.md', 'docs/add-game.md', 'LICENSE'];
const option = (name) => (process.argv.includes(name) ? path.resolve(process.argv[process.argv.indexOf(name) + 1]) : null);

if (process.platform !== 'win32') throw new Error('Windows で動かしてください');
const info = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
if (process.argv.includes('--as')) info.version = process.argv[process.argv.indexOf('--as') + 1];
const { version } = info;
const nodeDir = option('--node');
const out = option('--out') || path.join(ROOT, 'dist');
const work = path.join(out, 'work');
const stage = path.join(work, 'stage');
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(path.join(stage, 'runtime'), { recursive: true });
fs.mkdirSync(path.join(stage, 'licenses'));

// 本体。git に入っているものだけ(作った人の設定や記録が、まぎれこまないように)
const files = execFileSync('git', ['ls-files', '-z', '--', ...APP], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
const forgotten = execFileSync('git', ['ls-files', '-o', '--exclude-standard', '--', ...APP], { cwd: ROOT, encoding: 'utf8' }).trim();
if (forgotten) throw new Error(`git に足していないファイルがあります:\n${forgotten}`);
for (const f of files) {
  fs.mkdirSync(path.dirname(path.join(stage, 'app', f)), { recursive: true });
  fs.copyFileSync(path.join(ROOT, f), path.join(stage, 'app', f));
}

if (process.argv.includes('--as')) fs.writeFileSync(path.join(stage, 'app', 'package.json'), `${JSON.stringify(info, null, 2)}\n`);

// Node.js
const node = nodeDir ? path.join(nodeDir, 'node.exe') : process.execPath;
fs.copyFileSync(node, path.join(stage, 'runtime', 'node.exe'));
fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(stage, 'licenses', 'HereComesANewStreamer.txt'));
if (nodeDir) fs.copyFileSync(path.join(nodeDir, 'LICENSE'), path.join(stage, 'licenses', 'Node.js.txt'));
const nodeVersion = execFileSync(node, ['--version'], { encoding: 'utf8' }).trim();
fs.writeFileSync(path.join(stage, 'README.txt'), `\ufeff配信者現る！ ${version}\r\n\r\n起動: HereComesANewStreamer.exe\r\n設定と記録: %LOCALAPPDATA%\\HereComesANewStreamer\r\n使い方: app\\docs\\setup.md\r\n\r\nNode.js ${nodeVersion} (https://nodejs.org/) を一緒に入れています。利用条件は licenses フォルダにあります。\r\n`);

// 起動役とアンインストーラーとインストーラー
const icon = path.join(work, 'app.ico');
fs.writeFileSync(icon, makeIcon());
const versionFile = path.join(work, 'version.cs');
fs.writeFileSync(versionFile, `static partial class Names { public const string Version = "${version.match(/^\d+\.\d+\.\d+/)[0]}"; }\n`);
const NET = path.join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
const compile = (to, source, ...more) =>
  execFileSync(path.join(NET, 'csc.exe'), [
    '/nologo', '/target:winexe', '/platform:anycpu', '/optimize+', '/warn:4', '/warnaserror+', '/codepage:65001', '/utf8output', `/out:${to}`, `/win32icon:${icon}`, `/win32manifest:${path.join(HERE, 'app.manifest')}`,
    '/r:System.dll', '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll', '/r:System.IO.Compression.dll', '/r:System.IO.Compression.FileSystem.dll',
    ...more, path.join(HERE, 'names.cs'), versionFile, path.join(HERE, source),
  ], { stdio: ['ignore', 'inherit', 'inherit'] });
compile(path.join(stage, 'HereComesANewStreamer.exe'), 'launcher.cs');
compile(path.join(stage, 'Uninstall.exe'), 'setup.cs');
const payload = path.join(work, 'payload.zip');
execFileSync(path.join(process.env.WINDIR, 'System32', 'tar.exe'), ['-a', '-c', '-f', payload, '-C', stage, ...fs.readdirSync(stage)]);
const setup = path.join(out, `HereComesANewStreamer-Setup-${version}${nodeDir ? '' : '-test'}.exe`);
compile(setup, 'setup.cs', `/resource:${payload},payload.zip`, `/resource:${path.join(HERE, 'banner.jpg')},banner.jpg`);
fs.rmSync(work, { recursive: true, force: true });
console.log(`${setup}\n${(fs.statSync(setup).size / 1024 / 1024).toFixed(1)} MB / 本体 ${files.length} 個 / Node.js ${nodeVersion}${nodeDir ? '' : '\n試し用です(Node.js の利用条件の文が入っていないので、配らないでください)'}`);
