const reactHooks = [
  'useCallback', 'useContext', 'useDebugValue', 'useDeferredValue', 'useEffect', 'useId',
  'useImperativeHandle', 'useInsertionEffect', 'useLayoutEffect', 'useMemo', 'useReducer',
  'useRef', 'useState', 'useSyncExternalStore', 'useTransition',
];
const domPackages = new Set(['react-dom', 'react-dom/client']);
const mountMethods = new Set(['createRoot', 'hydrateRoot', 'render', 'hydrate']);
const relativeImport = /^(?:\.{1,2}\/|\/)/;
export const projectAlias = (name) => name.startsWith('@/') || name.startsWith('#');

export function lineMessage(message, line) {
  return line ? `Line ${line}. ${message}` : message;
}

export function importMessage(name) {
  const label = JSON.stringify(name);
  if (projectAlias(name) || relativeImport.test(name)) {
    return `Could not load the file ${label}. Include it when you build your site, then publish the built site as a zip.`;
  }
  return `Could not load the import ${label}. Check the package and export names, or build your site and publish it as a zip.`;
}

export function compileReactPage(babel, source, baseUrl) {
  const imports = [];
  let mountsItself = false;
  let appExport;
  const plugin = ({ types: t }) => ({
    visitor: {
      Program: {
        exit(program) {
          // The TypeScript preset has removed type-only bindings by this point.
          program.scope.crawl();
          const domBindings = new Map();
          const addFallback = (name, from, named = true) => {
            if (program.scope.hasBinding(name)) return;
            const id = t.identifier(name);
            const binding = named ? t.importSpecifier(id, id) : t.importDefaultSpecifier(id);
            program.unshiftContainer('body', t.importDeclaration([binding], t.stringLiteral(from)));
            if (domPackages.has(from)) domBindings.set(name, named ? name : 'namespace');
          };
          if (program.scope.hasGlobal('React')) addFallback('React', 'react', false);
          if (program.scope.hasGlobal('ReactDOM')) addFallback('ReactDOM', 'react-dom', false);
          if (program.scope.hasGlobal('createRoot')) addFallback('createRoot', 'react-dom/client');
          for (const hook of reactHooks) {
            if (program.scope.hasGlobal(hook)) addFallback(hook, 'react');
          }

          function resolve(node, record) {
            const name = node.value;
            if (relativeImport.test(name)) {
              node.value = new URL(name, baseUrl).href;
              delete node.extra;
            }
            if (record) imports.push({ name, target: node.value, line: node.loc?.start.line });
          }

          for (const { node } of program.get('body')) {
            if (!node.source) continue;
            resolve(node.source, true);
            if (!t.isImportDeclaration(node) || !domPackages.has(node.source.value)) continue;
            for (const spec of node.specifiers) {
              const name = spec.imported?.name ?? spec.imported?.value ?? 'default';
              domBindings.set(spec.local.name, name === 'default' ? 'namespace' : name);
            }
          }

          program.traverse({
            CallExpression(path) {
              const { callee, arguments: args } = path.node;
              if (t.isImport(callee) && t.isStringLiteral(args[0])) resolve(args[0], false);
              if (path.getFunctionParent()) return;
              if (t.isIdentifier(callee) && mountMethods.has(domBindings.get(callee.name))) {
                mountsItself = true;
              }
              if (t.isMemberExpression(callee) && t.isIdentifier(callee.object) &&
                  domBindings.get(callee.object.name) === 'namespace' &&
                  mountMethods.has(callee.computed ? callee.property.value : callee.property.name)) {
                mountsItself = true;
              }
            },
          });

          if (program.scope.hasBinding('App')) {
            appExport = program.scope.generateUidIdentifier('dropkilnApp').name;
            program.pushContainer('body', t.exportNamedDeclaration(null, [
              t.exportSpecifier(t.identifier('App'), t.identifier(appExport)),
            ]));
          }
        },
      },
    },
  });
  const { code } = babel.transform(source, {
    filename: 'artifact.tsx',
    presets: ['react', 'typescript'],
    plugins: [plugin],
    retainLines: true,
  });
  return { code, imports, mountsItself, appExport };
}

export async function openReactPage({ source, errorLabel }) {
  const root = document.getElementById('root');
  const html = document.documentElement;
  const loading = document.getElementById('__loading');
  const errorPanel = document.getElementById('__artifact_error');
  let moduleUrl;
  let slow;

  const watch = new MutationObserver(done);
  function done() {
    clearTimeout(slow);
    watch.disconnect();
    loading.remove();
    html.classList.remove('dk-wait');
    document.getElementById('__scheme')?.remove();
  }
  function sourceLine(error) {
    if (!moduleUrl) return undefined;
    const frame = error?.stack?.split('\n').find((row) => row.includes(`${moduleUrl}:`));
    return frame?.slice(frame.indexOf(moduleUrl) + moduleUrl.length).split(':')[1];
  }
  function showError(message, line) {
    if (html.hasAttribute('data-render-failed')) return;
    // The preview renderer skips captures of this page.
    html.setAttribute('data-render-failed', '');
    done();
    root.hidden = true;
    document.head.append(document.getElementById('__error_style').content);
    try {
      const theme = localStorage.getItem('artifactTheme');
      if (theme === 'dark' || theme === 'light') html.setAttribute('data-theme', theme);
    } catch {}
    errorPanel.querySelector('h1').textContent = errorLabel.trim().replace(/:$/, '');
    errorPanel.querySelector('pre').textContent = lineMessage(message, line);
    errorPanel.hidden = false;
  }

  window.addEventListener('error', (event) => {
    if (event.message) showError(event.error?.message || event.message, sourceLine(event.error));
  });
  window.addEventListener('unhandledrejection', (event) => {
    showError(event.reason?.message || String(event.reason), sourceLine(event.reason));
  });
  // The preview renderer takes a picture, and a picture of "Opening" is worse than none.
  if (/HeadlessChrome/.test(navigator.userAgent)) done();
  else {
    watch.observe(root, { childList: true });
    slow = setTimeout(() => {
      loading.textContent = 'Still opening. Check your connection and reload if the page stays here.';
    }, 12000);
  }

  if (!window.Babel) {
    showError('The React viewer did not load. Check your connection and reload.');
    return;
  }
  let page;
  try {
    page = compileReactPage(window.Babel, source, document.baseURI);
  } catch (error) {
    const message = error.message.split('\n')[0].replace(/^.*?artifact\.tsx: /, '').replace(/ \(\d+:\d+\)$/, '');
    showError(message, error.loc?.line);
    return;
  }
  const alias = page.imports.find(({ name }) => projectAlias(name));
  if (alias) {
    showError(importMessage(alias.name), alias.line);
    return;
  }
  try {
    moduleUrl = URL.createObjectURL(new Blob([page.code], { type: 'text/javascript' }));
    const components = await import(moduleUrl);
    if (page.mountsItself) return;

    const React = (await import('react')).default;
    const isComponent = (value) => typeof value === 'function' || React.isValidElement(value) ||
      value?.$$typeof === Symbol.for('react.memo') || value?.$$typeof === Symbol.for('react.forward_ref') ||
      value?.$$typeof === Symbol.for('react.lazy');
    const names = Object.keys(components).filter((name) => isComponent(components[name]));
    const entry = Object.hasOwn(components, 'default') ? 'default'
      : ['App', page.appExport, ...names.filter((name) => /^[A-Z]/.test(name))]
        .find((name) => names.includes(name)) ?? (names.length === 1 ? names[0] : undefined);
    if (entry === undefined) {
      showError('Export the React component you want to show, for example with export default App.');
      return;
    }
    const component = components[entry];
    const { createRoot } = await import('react-dom/client');
    createRoot(root).render(React.isValidElement(component) ? component : React.createElement(component));
  } catch (error) {
    const line = sourceLine(error);
    const message = error?.message || String(error);
    if (!line) {
      const linked = page.imports.find(({ name, target }) => {
        if (message.includes(`'${name}'`)) return true;
        try { return message.includes(import.meta.resolve(target)); } catch { return false; }
      });
      if (linked) {
        showError(importMessage(linked.name), linked.line);
        return;
      }
      // Browsers sometimes give a failed module load without naming its URL.
      if (/Failed to fetch|error loading|Importing a module script failed|Load failed/i.test(message)) {
        const results = await Promise.allSettled(page.imports.map(({ target }) => import(target)));
        const failed = page.imports[results.findIndex((item) => item.status === 'rejected')];
        if (failed) {
          showError(importMessage(failed.name), failed.line);
          return;
        }
      }
    }
    showError(message, line);
  }
}
