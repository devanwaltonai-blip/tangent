// Refresh assets/fonts from the @fontsource packages (dev dependencies).
// The fonts are committed, so this only needs to run when upgrading them.
//
// STIX Two is licensed under the SIL Open Font License 1.1 (assets/fonts/OFL.txt).

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const from = (pkg, file) => path.join(root, 'node_modules', '@fontsource', pkg, file);
const to = (file) => path.join(root, 'assets', 'fonts', file);

const copies = [
  // One file holds the whole math font, including its OpenType MATH table.
  [from('stix-two-math', 'files/stix-two-math-latin-400-normal.woff2'), to('STIXTwoMath-Regular.woff2')],
  [from('stix-two-text', 'files/stix-two-text-latin-400-normal.woff2'), to('STIXTwoText-400-normal.woff2')],
  [from('stix-two-text', 'files/stix-two-text-latin-400-italic.woff2'), to('STIXTwoText-400-italic.woff2')],
  [from('stix-two-text', 'files/stix-two-text-latin-700-normal.woff2'), to('STIXTwoText-700-normal.woff2')],
  [from('stix-two-math', 'LICENSE'), to('OFL.txt')],
];

await fs.mkdir(to(''), { recursive: true });
for (const [source, target] of copies) {
  await fs.copyFile(source, target);
  console.log(path.relative(root, target));
}
