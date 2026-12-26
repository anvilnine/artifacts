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

const moduleLoadFailed = (message) => /failed to fetch|error loading|importing a module script failed|load failed|networkerror/i.test(message);

// Safari before 16.4 and Firefox before 108 have no import maps. There the names a page imports are
// written out as addresses. A package from the CDN asks the map for React; without a map it has to
// bring its own, so then the page takes that same React for everything.
const CDN = 'https://esm.sh/';
const cdnReact = {
  react: 'react@18.3.1', 'react/jsx-runtime': 'react@18.3.1/jsx-runtime',
  'react-dom': 'react-dom@18.3.1?deps=react@18.3.1', 'react-dom/client': 'react-dom@18.3.1/client?deps=react@18.3.1',
};

export function writtenOut(page, importMap, base) {
  const mapped = (target) => new URL(Object.hasOwn(importMap, target) ? importMap[target] : target, base).href;
  const names = new Set((page.imports ?? []).map(({ target }) => target));
  const shared = [...names].some((target) => mapped(target).includes('external=react'));
  const address = (target) => shared && Object.hasOwn(cdnReact, target)
    ? CDN + cdnReact[target]
    : mapped(target).replace(/\bexternal=[\w,-]+/, 'deps=react@18.3.1,react-dom@18.3.1');
  // Only the name in an import or export statement, or in import(), is written out.
  const code = page.code?.replace(
    /((?:^|[;}\n])\s*(?:(?:import|export)\b[^'";]*?\bfrom\s*|import\s*)|\bimport\s*\(\s*)(["'])([^'"\n]+)\2/g,
    (all, before, quote, name) => names.has(name) ? before + JSON.stringify(address(name)) : all,
  );
  return { code, address };
}

export async function openReactPage({ page, errorLabel }) {
  const root = document.getElementById('root');
  const html = document.documentElement;
  const loading = document.getElementById('__loading');
  const errorPanel = document.getElementById('__artifact_error');
  const { imports: importMap } = JSON.parse(document.getElementById('__import_map').textContent);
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
  function showError(message, line, retry = false) {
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
    errorPanel.querySelector('button').hidden = !retry;
    // The reader can take the file itself, where this address serves it. A pinned copy has another
    // address, and its file there would be the newest one, so it gets no link.
    const file = errorPanel.querySelector('a[download]');
    if (file && retry && /^\/a\/[a-z0-9-]+$/.test(location.pathname)) {
      file.href = location.pathname + '/source?download=1';
      file.hidden = false;
    }
    errorPanel.querySelector('.lead').hidden = retry;
    errorPanel.hidden = false;
  }
  const showLibraryError = () => showError('A library this page needs could not load.', undefined, true);
  const maps = HTMLScriptElement.supports?.('importmap');
  const { code, address } = maps ? { code: page.code, address: (target) => target } : writtenOut(page, importMap, document.baseURI);
  const resolve = (target) => {
    const at = address(target);
    return new URL(Object.hasOwn(importMap, at) ? importMap[at] : at, document.baseURI);
  };
  const load = (target) => import(address(target));
  // A library that has to arrive over the network: one from elsewhere, or one Dropkiln serves. When
  // it does not, the page is not at fault and another try can work.
  const fetched = (target) => {
    try {
      const url = resolve(target);
      return ['https:', 'http:'].includes(url.protocol) && (url.origin !== location.origin || url.pathname.startsWith('/viewer-assets/'));
    } catch {
      return false;
    }
  };
  errorPanel.querySelector('button').onclick = () => location.reload();

  window.addEventListener('error', (event) => {
    if (event.message) showError(event.error?.message || event.message, sourceLine(event.error));
  });
  window.addEventListener('unhandledrejection', (event) => {
    const message = event.reason?.message || String(event.reason);
    if (moduleLoadFailed(message) && page.imports?.some(({ target }) => fetched(target))) showLibraryError();
    else showError(message, sourceLine(event.reason));
  });
  // The preview renderer takes a picture, and a picture of "Opening" is worse than none.
  if (/HeadlessChrome/.test(navigator.userAgent)) done();
  else {
    watch.observe(root, { childList: true });
    slow = setTimeout(() => {
      loading.textContent = 'Still opening. Check your connection and reload if the page stays here.';
    }, 12000);
  }

  if (page.error) {
    showError(page.error.message, page.error.line);
    return;
  }
  const alias = page.imports.find(({ name, dynamic }) => !dynamic && projectAlias(name));
  if (alias) {
    showError(importMessage(alias.name), alias.line);
    return;
  }
  try {
    moduleUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const [components, { default: React }, { createRoot }] = await Promise.all([
      import(moduleUrl), load('react'), load('react-dom/client'),
    ]);
    if (page.mountsItself) return;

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
    createRoot(root).render(React.isValidElement(component) ? component : React.createElement(component));
  } catch (error) {
    const line = sourceLine(error);
    const message = error?.message || String(error);
    if (!line) {
      const imports = page.imports.filter(({ dynamic }) => !dynamic);
      const missingModule = moduleLoadFailed(message);
      const linked = imports.find(({ name, target }) => {
        if (message.includes(`'${name}'`)) return true;
        try { return message.includes(resolve(target).href); } catch { return false; }
      });
      if (linked) {
        if (missingModule && fetched(linked.target)) showLibraryError();
        else showError(importMessage(linked.name), linked.line);
        return;
      }
      // Browsers sometimes give a failed module load without naming its URL.
      if (missingModule) {
        const results = await Promise.allSettled(imports.map(({ target }) => load(target)));
        const failed = imports[results.findIndex((item) => item.status === 'rejected')];
        if (failed) {
          if (fetched(failed.target)) showLibraryError();
          else showError(importMessage(failed.name), failed.line);
          return;
        }
        // No import of the page's own failed, so it was one of the libraries under them.
        showLibraryError();
        return;
      }
    }
    showError(message, line);
  }
}
