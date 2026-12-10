import { copyFile, cp, mkdir } from 'node:fs/promises';
const out = 'public/vendor';
await mkdir(out, { recursive: true });
await Promise.all([
  copyFile('node_modules/hls.js/dist/hls.light.min.js', out + '/hls.light.min.js'),
  copyFile('node_modules/hls.js/LICENSE', out + '/hls-LICENSE.txt'),
  copyFile('node_modules/katex/LICENSE', out + '/katex-LICENSE.txt'),
  copyFile('node_modules/katex/dist/katex.min.css', out + '/katex.min.css'),
  cp('node_modules/katex/dist/fonts', out + '/fonts', { recursive: true })
]);
