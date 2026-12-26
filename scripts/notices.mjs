import { readFileSync, writeFileSync } from 'node:fs';

const read = (name) => readFileSync(name, 'utf8').trim();
const notices = [
  'Forma Studio',
  read('LICENSE'),
  'Local fonts in fonts/ are distributed unchanged under SIL Open Font License 1.1. See fonts/Geist-OFL.txt, fonts/GeistMono-OFL.txt and fonts/Newsreader-OFL.txt.',
  'Feather icon portions in Lucide — https://github.com/feathericons/feather/blob/main/LICENSE',
  read('public/licenses/feather.txt'),
  'LTC data in the Three.js area-light module — https://github.com/selfshadow/ltc_code/blob/master/LICENSE',
  read('public/licenses/ltc.txt'),
];
for (const name of [
  'react',
  'react-dom',
  'scheduler',
  'three',
  'lucide-react',
  'mp4-muxer',
  'vite',
  'esbuild',
  'rollup',
]) {
  const dir = 'node_modules/' + name + '/';
  const pkg = JSON.parse(read(dir + 'package.json'));
  const license = read(
    dir + (['vite', 'esbuild', 'rollup'].includes(name) ? 'LICENSE.md' : 'LICENSE'),
  );
  notices.push(
    name + ' ' + pkg.version + ' — https://www.npmjs.com/package/' + name,
    license.split('# Licenses of bundled dependencies')[0].trim(),
  );
}
const content = notices.join('\n\n') + '\n';
const target = 'public/THIRD-PARTY-NOTICES.txt';
if (process.argv.includes('--check')) {
  if (read(target) !== content.trim())
    throw new Error('Update bundled license notices with npm run notices.');
} else writeFileSync(target, content);
