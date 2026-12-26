import { transformSync } from '@babel/core';
import react from '@babel/preset-react';
import typescript from '@babel/preset-typescript';

const reactHooks = [
  'useCallback', 'useContext', 'useDebugValue', 'useDeferredValue', 'useEffect', 'useId',
  'useImperativeHandle', 'useInsertionEffect', 'useLayoutEffect', 'useMemo', 'useReducer',
  'useRef', 'useState', 'useSyncExternalStore', 'useTransition',
];
const domPackages = new Set(['react-dom', 'react-dom/client']);
const mountMethods = new Set(['createRoot', 'hydrateRoot', 'render', 'hydrate']);
const relativeImport = /^(?:\.{1,2}\/|\/)/;
export function compileReactPage(source) {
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

          function resolve(node, dynamic = false) {
            const name = node.value;
            if (relativeImport.test(name)) {
              // The blob module has no useful URL. The page's import map resolves these names.
              node.value = 'dropkiln-relative:' + encodeURIComponent(name.toWellFormed());
              delete node.extra;
            }
            imports.push({ name, target: node.value, line: node.loc?.start.line, dynamic });
          }

          for (const { node } of program.get('body')) {
            if (!node.source) continue;
            resolve(node.source);
            if (!t.isImportDeclaration(node) || !domPackages.has(node.source.value)) continue;
            for (const spec of node.specifiers) {
              const name = spec.imported?.name ?? spec.imported?.value ?? 'default';
              domBindings.set(spec.local.name, name === 'default' ? 'namespace' : name);
            }
          }

          program.traverse({
            CallExpression(path) {
              const { callee, arguments: args } = path.node;
              if (t.isImport(callee) && t.isStringLiteral(args[0])) resolve(args[0], true);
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
  const { code } = transformSync(source, {
    filename: 'artifact.tsx',
    presets: [react, typescript],
    babelrc: false,
    configFile: false,
    plugins: [plugin],
    retainLines: true,
  });
  return { code, imports, mountsItself, appExport };
}
