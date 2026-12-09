import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const partsDir = join(root, 'client');
const partFiles = readdirSync(partsDir)
  .filter((f) => f.endsWith('.js'))
  .sort();

const header = `window.__ModuleLoader__.load({
  id: '@local/dsh-discord',
  factory(require) {
    const React = require('react');
    const ReactDOM = require('react-dom');
    const {
      createElement: h,
      Component,
      Fragment,
      useCallback,
      useEffect,
      useLayoutEffect,
      useMemo,
      useRef,
      useState,
      useSyncExternalStore,
    } = React;
`;

const body = partFiles
  .map((file) => {
    const code = readFileSync(join(partsDir, file), 'utf8');
    return `\n    // ===== ${file} =====\n${code}\n`;
  })
  .join('\n');

const footer = `  },\n});\n`;

writeFileSync(join(root, 'client.js'), header + body + footer, 'utf8');
console.log(`[build-client] assembled ${partFiles.length} parts -> client.js`);
