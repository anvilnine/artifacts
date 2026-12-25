import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const require = createRequire(import.meta.url);
const compress = promisify(gzip);
const shell = (name) => new URL(`../shells/${name}`, import.meta.url);
const fromPackage = (name, file) => path.join(path.dirname(require.resolve(`${name}/package.json`)), file);
const text = (name, file) => readFile(fromPackage(name, file), 'utf8');
const notice = (license) => `/*!\n${license.trim()}\n*/\n`;

// React 18 ships CommonJS. Give its production files an ES module entry while keeping the same
// React instance everywhere, including in a CDN package that imports React or React DOM.
function commonJs(name, code) {
  return `const ${name} = (() => {
const module = { exports: {} };
const exports = module.exports;
${code}
return module.exports;
})();\n`;
}

function expose(value, names) {
  return `export default ${value};\nexport const { ${names} } = ${value};\n`;
}

export async function loadViewerAssets() {
  const assets = new Map();
  async function add(name, ext, body) {
    const bytes = Buffer.from(body);
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
    const file = `${name}.${hash}.${ext}`;
    assets.set(file, { bytes, gzip: bytes.length >= 1024 ? await compress(bytes) : null });
    return `/viewer-assets/${file}`;
  }
  const js = (name, body) => add(name, 'js', body);
  const [
    reactCode, domCode, schedulerCode, jsxCode, reactLicense, domLicense, schedulerLicense,
    tailwindCode, tailwindLicense, diagramCode, diagramLicense, diagramCss, bpmnCss, jsxViewer,
  ] = await Promise.all([
    text('react', 'cjs/react.production.min.js'),
    text('react-dom', 'cjs/react-dom.production.min.js'),
    text('scheduler', 'cjs/scheduler.production.min.js'),
    text('react', 'cjs/react-jsx-runtime.production.min.js'),
    text('react', 'LICENSE'),
    text('react-dom', 'LICENSE'),
    text('scheduler', 'LICENSE'),
    // The browser build is not on npm. This is https://cdn.tailwindcss.com/3.4.17, unchanged.
    readFile(shell('tailwindcss-3.4.17.js'), 'utf8'),
    readFile(shell('tailwind-license.txt'), 'utf8'),
    text('bpmn-js', 'dist/bpmn-navigated-viewer.production.min.js'),
    text('bpmn-js', 'LICENSE'),
    text('bpmn-js', 'dist/assets/diagram-js.css'),
    text('bpmn-js', 'dist/assets/bpmn-js.css'),
    readFile(shell('jsx-runtime.js'), 'utf8'),
  ]);
  const react = await js('react', notice(reactLicense) + commonJs('React', reactCode)
    + expose('React', Object.keys(require(fromPackage('react', 'cjs/react.production.min.js'))).join(', ')));
  const reactImport = `import React from "./${path.basename(react)}";\n`;
  const [dom, jsx] = await Promise.all([
    js('react-dom', notice(domLicense) + notice(schedulerLicense) + reactImport
      + commonJs('Scheduler', schedulerCode)
      + commonJs('ReactDOM', domCode.replaceAll('require("react")', 'React').replaceAll('require("scheduler")', 'Scheduler'))
      + expose('ReactDOM', Object.keys(require(fromPackage('react-dom', 'cjs/react-dom.production.min.js'))).join(', '))),
    js('react-jsx', notice(reactLicense) + reactImport
      + commonJs('jsxRuntime', jsxCode.replaceAll('require("react")', 'React'))
      + expose('jsxRuntime', 'Fragment, jsx, jsxs')),
  ]);
  const [client, tailwind, diagram, diagramStyles, bpmnStyles, jsxRuntime] = await Promise.all([
    js('react-dom-client', `import { createRoot, hydrateRoot } from "./${path.basename(dom)}";
export { createRoot, hydrateRoot };
export default { createRoot, hydrateRoot };\n`),
    js('tailwind', notice(tailwindLicense) + tailwindCode),
    js('bpmn-navigated-viewer', notice(diagramLicense) + diagramCode),
    add('diagram', 'css', diagramCss),
    add('bpmn', 'css', bpmnCss),
    js('jsx-viewer', jsxViewer),
  ]);
  return {
    assets, tailwind, diagram, diagramStyles, bpmnStyles, jsxRuntime,
    reactImports: { react, 'react-dom': dom, 'react-dom/client': client, 'react/jsx-runtime': jsx },
  };
}
