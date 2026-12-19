import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  DiagramTool,
  diagramToolSpec,
  vegaNumberLocale,
  withVegaNumberLocale,
  type DiagramService,
  type RenderInput,
} from '@idaria/diagrams';

const SPEC = JSON.stringify({
  $schema: 'https://vega.github.io/schema/vega-lite/v5.json',
  data: { values: [{ q: 'Q1', v: 182000 }] },
  mark: 'bar',
  encoding: { x: { field: 'q' }, y: { field: 'v', type: 'quantitative' } },
});

/** A tool whose service records the input it was asked to render. */
function recordingTool(): { tool: DiagramTool; seen: RenderInput[] } {
  const seen: RenderInput[] = [];
  const service = {
    render: (input: RenderInput) => {
      seen.push(input);
      return Promise.resolve({ kind: input.kind, url: 'http://example/x.png', key: 't/x.png', cacheHit: false });
    },
  } as unknown as DiagramService;
  return { tool: new DiagramTool(service), seen };
}

function numberLocaleOf(source: string | undefined): unknown {
  const spec = JSON.parse(source ?? '{}') as { config?: { locale?: { number?: unknown } } };
  return spec.config?.locale?.number;
}

describe('vegaNumberLocale', () => {
  it('reads the separators of the language', () => {
    assert.deepEqual(vegaNumberLocale('de'), {
      decimal: ',',
      thousands: '.',
      grouping: [3],
      currency: ['$', ''],
    });
    assert.equal(vegaNumberLocale('en')?.thousands, ',');
    assert.equal(vegaNumberLocale('en-GB')?.decimal, '.');
  });

  it('writes a space-like group separator as a no-break space', () => {
    assert.equal(vegaNumberLocale('fr')?.thousands, '\u00a0');
  });

  it('keeps Latin digits and separators for a language with its own numerals', () => {
    const locale = vegaNumberLocale('ar-EG');
    assert.ok(locale);
    assert.match(locale.decimal, /^[.,]$/);
  });

  it('is undefined for a tag the runtime rejects', () => {
    assert.equal(vegaNumberLocale('not a language'), undefined);
  });
});

describe('withVegaNumberLocale', () => {
  it('adds config.locale.number and keeps the rest of the spec', () => {
    const out = JSON.parse(withVegaNumberLocale(SPEC, 'de')) as Record<string, unknown>;
    assert.deepEqual(out.config, { locale: { number: vegaNumberLocale('de') } });
    assert.deepEqual({ ...out, config: undefined }, { ...(JSON.parse(SPEC) as object), config: undefined });
  });

  it('keeps other config and a time locale of the spec', () => {
    const spec = JSON.stringify({ mark: 'bar', config: { background: 'white', locale: { time: { months: [] } } } });
    const out = JSON.parse(withVegaNumberLocale(spec, 'de')) as { config: Record<string, unknown> };
    assert.equal(out.config.background, 'white');
    assert.deepEqual(out.config.locale, { time: { months: [] }, number: vegaNumberLocale('de') });
  });

  it('leaves a spec that sets its own number locale unchanged', () => {
    const spec = JSON.stringify({ mark: 'bar', config: { locale: { number: { decimal: ',', thousands: "'" } } } });
    assert.equal(withVegaNumberLocale(spec, 'de'), spec);
  });

  it('leaves a source it cannot extend unchanged', () => {
    for (const source of ['{ not json', '[1,2]', '"text"', '{"config":"x"}', '{"config":{"locale":[]}}']) {
      assert.equal(withVegaNumberLocale(source, 'de'), source);
    }
    assert.equal(withVegaNumberLocale(SPEC, 'not a language'), SPEC);
  });
});

describe('render_diagram — locale', () => {
  it('offers locale in the tool schema and asks for it in the description', () => {
    assert.ok('locale' in diagramToolSpec.input_schema.properties);
    assert.ok(!diagramToolSpec.input_schema.required.includes('locale'));
    assert.match(diagramToolSpec.description, /`locale`/);
  });

  it('renders a Vega-Lite chart with the number format of the given language', async () => {
    const { tool, seen } = recordingTool();
    const out = await tool.handle({ kind: 'vegalite', source: SPEC, locale: 'de' });
    assert.ok(!out.startsWith('Error'), out);
    assert.deepEqual(numberLocaleOf(seen[0]?.source), vegaNumberLocale('de'));
    assert.ok(!('locale' in (seen[0] ?? {})), 'locale is not passed on to the service');
  });

  it('passes the source through unchanged without locale', async () => {
    const { tool, seen } = recordingTool();
    await tool.handle({ kind: 'vegalite', source: SPEC });
    assert.equal(seen[0]?.source, SPEC);
  });

  it('ignores locale for the other kinds', async () => {
    const { tool, seen } = recordingTool();
    await tool.handle({ kind: 'mermaid', source: 'graph TD; A-->B', locale: 'de' });
    assert.equal(seen[0]?.source, 'graph TD; A-->B');
  });

  it('renders with an unknown locale instead of failing the call', async () => {
    const { tool, seen } = recordingTool();
    const out = await tool.handle({ kind: 'vegalite', source: SPEC, locale: 'not a language' });
    assert.ok(!out.startsWith('Error'), out);
    assert.equal(seen[0]?.source, SPEC);
  });
});
