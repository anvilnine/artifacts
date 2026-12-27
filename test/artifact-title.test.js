// Nearly every React page's component is called "App", and a library full of them tells nothing apart.
import test from 'node:test';
import assert from 'node:assert/strict';

import { guessArtifactTitle } from '../lib/artifact-title.js';

test('a React page is named after its component, and after its file when that name says nothing', () => {
  const title = (source) => guessArtifactTitle('tsx', source, 'price-quote.tsx');
  assert.equal(title('export default function PriceCalculator() { return <h1>{total}</h1> }'), 'Price Calculator');
  assert.equal(title('const RoomPlan = () => null;\nexport default RoomPlan;'), 'Room Plan');
  assert.equal(title('export default function App() { return <h1>{total}</h1> }'), 'Price quote');
  assert.equal(title('export default () => <main />'), 'Price quote');
});

test('Markdown titles keep inline formatting rules and references defined below the heading', () => {
  const title = (source) => guessArtifactTitle('md', source, 'notes.md');
  assert.equal(title('# **Café** &amp; `notes` ##\r\n\r\n# Other'), 'Café & notes');
  assert.equal(title('# [Report][ref]\n\n[ref]: /page'), 'Report');
  assert.equal(title('# First\u2028part\n\n# Other'), 'Other');
});
