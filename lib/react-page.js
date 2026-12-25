import { importMessage, lineMessage, projectAlias } from '../shells/jsx-runtime.js';

// The external flags make these packages use the same React instance as the viewer.
const pinnedImports = {
  react: 'https://esm.sh/react@18.3.1',
  'react/jsx-runtime': 'https://esm.sh/react@18.3.1/jsx-runtime',
  'react-dom': 'https://esm.sh/react-dom@18.3.1',
  'react-dom/client': 'https://esm.sh/react-dom@18.3.1/client',
  recharts: 'https://esm.sh/recharts@2.15.0?external=react,react-dom',
  'lucide-react': 'https://esm.sh/lucide-react@0.462.0?external=react',
};

export async function reactPageImports(source) {
  const { parse } = await import('@babel/parser');
  const imports = { __proto__: null, ...pinnedImports };
  const warnings = [];
  let nodes;
  try {
    nodes = parse(source, { sourceType: 'module', plugins: ['jsx', 'typescript'], attachComment: false }).program.body;
  } catch (error) {
    return {
      imports,
      warnings: [lineMessage(error.message.replace(/ \(\d+:\d+\)$/, ''), error.loc?.line)],
    };
  }

  const seen = new Set();
  for (const node of nodes) {
    if (!node.source || node.importKind === 'type' || node.exportKind === 'type') continue;
    if (node.specifiers?.length && node.specifiers.every((spec) => spec.importKind === 'type' || spec.exportKind === 'type')) continue;
    const name = node.source.value;
    if (seen.has(name) || Object.hasOwn(imports, name)) continue;
    seen.add(name);
    if (projectAlias(name)) {
      warnings.push(lineMessage(importMessage(name), node.source.loc.start.line));
    } else if (!/^(?:[./]|[a-z][a-z\d+.-]*:)/i.test(name)) {
      imports[name] = `https://esm.sh/${name}?external=react,react-dom`;
    }
  }
  return { imports, warnings };
}

// Script elements are raw text, even with a JSON type. Keep HTML delimiters out of that text.
export function scriptJson(value) {
  return JSON.stringify(value).replaceAll('<', '\\u003c');
}
