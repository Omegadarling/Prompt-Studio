import { readFile } from 'node:fs/promises';

// The UI tests run public/app.js in a small stand-in page, where browser imports
// do not exist. This hands them the script without its import lines, plus
// everything those lines ask for.
const script = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
const IMPORT = /^import \{[^}]+\} from '\/([\w-]+\.m?js)';\s*/gm;

export const appModules = Object.assign({}, ...await Promise.all([...script.matchAll(IMPORT)]
  .map(([, file]) => import(`../${file.endsWith('.mjs') ? '' : 'public/'}${file}`))));
export const appSource = script.replace(IMPORT, '');
