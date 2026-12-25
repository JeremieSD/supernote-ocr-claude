import {
  findAnchor,
  inlineText,
  outlineOf,
  parseInline,
  parseMarkdown,
  parseProperties,
  type Block,
  type Inline,
} from '../../src/core/markdown/parse';

/** Compact rendering of inlines, to keep expectations readable. */
function show(inlines: Inline[]): string {
  return inlines
    .map(node => {
      switch (node.type) {
        case 'text':
          return node.text;
        case 'strong':
          return '<b>' + show(node.children) + '</b>';
        case 'em':
          return '<i>' + show(node.children) + '</i>';
        case 'strike':
          return '<s>' + show(node.children) + '</s>';
        case 'highlight':
          return '<mark>' + show(node.children) + '</mark>';
        case 'code':
          return '<code>' + node.text + '</code>';
        case 'link':
          return (
            '<a ' +
            node.kind +
            '="' +
            node.target +
            (node.anchor ? '#' + node.anchor : '') +
            '">' +
            show(node.children) +
            '</a>'
          );
        case 'embed':
          return (
            '<embed ' +
            node.kind +
            '="' +
            node.target +
            (node.anchor ? '#' + node.anchor : '') +
            '"' +
            (node.alt ? ' alt="' + node.alt + '"' : '') +
            '>'
          );
        case 'tag':
          return '<tag>' + node.tag + '</tag>';
        case 'footnote':
          return '<fn>' + node.id + '</fn>';
        case 'break':
          return '<br>';
        default:
          return '';
      }
    })
    .join('');
}

const inline = (text: string) => show(parseInline(text));

function outline(blocks: Block[], indent = ''): string[] {
  const lines: string[] = [];
  for (const block of blocks) {
    switch (block.type) {
      case 'heading':
        lines.push(indent + 'h' + block.level + ' ' + show(block.inlines));
        break;
      case 'paragraph':
        lines.push(indent + 'p ' + show(block.inlines));
        break;
      case 'item':
        lines.push(
          indent +
            '  '.repeat(block.depth) +
            (block.marker === 'task'
              ? block.checked
                ? '[x] '
                : '[ ] '
              : block.marker === 'number'
              ? block.number + '. '
              : '- ') +
            show(block.inlines),
        );
        break;
      case 'code':
        lines.push(indent + 'code(' + block.lang + ') ' + JSON.stringify(block.text));
        break;
      case 'quote':
        lines.push(indent + 'quote');
        lines.push(...outline(block.blocks, indent + '  '));
        break;
      case 'callout':
        lines.push(indent + 'callout(' + block.kind + ') ' + show(block.title));
        lines.push(...outline(block.blocks, indent + '  '));
        break;
      case 'table':
        lines.push(indent + 'table ' + block.header.map(show).join(' | ') + ' [' + block.align.join(',') + ']');
        for (const row of block.rows) {
          lines.push(indent + '  row ' + row.map(show).join(' | '));
        }
        break;
      case 'rule':
        lines.push(indent + 'rule');
        break;
      case 'footnote':
        lines.push(indent + 'footnote ' + block.id + ': ' + show(block.inlines));
        break;
      default:
        break;
    }
  }
  return lines;
}

const blocks = (text: string) => outline(parseMarkdown(text).blocks);

describe('inline text', () => {
  it('reads emphasis', () => {
    expect(inline('plain **bold** and *italic* and _also_ and __strong__')).toBe(
      'plain <b>bold</b> and <i>italic</i> and <i>also</i> and <b>strong</b>',
    );
    expect(inline('~~gone~~ and ==marked==')).toBe('<s>gone</s> and <mark>marked</mark>');
    expect(inline('***both***')).toBe('<b><i>both</i></b>');
    expect(inline('**bold with *italic* inside**')).toBe('<b>bold with <i>italic</i> inside</b>');
    expect(inline('*a **b** c*')).toBe('<i>a <b>b</b> c</i>');
    expect(inline('**a *b***')).toBe('<b>a <i>b</i></b>');
  });

  it('leaves stray markers alone', () => {
    expect(inline('2 * 3 * 4')).toBe('2 * 3 * 4');
    expect(inline('snake_case_name and file_name.md')).toBe('snake_case_name and file_name.md');
    expect(inline('a * b and **unclosed')).toBe('a * b and **unclosed');
    expect(inline('**a*')).toBe('*<i>a</i>');
    expect(inline('1 = 2 and a ~ b')).toBe('1 = 2 and a ~ b');
    expect(inline('** not bold **')).toBe('** not bold **');
  });

  it('reads code spans and keeps their content literal', () => {
    expect(inline('use `**not bold**` here')).toBe('use <code>**not bold**</code> here');
    expect(inline('``a ` b``')).toBe('<code>a ` b</code>');
    expect(inline('*a `*` b*')).toBe('<i>a <code>*</code> b</i>');
    expect(inline('unclosed ` tick')).toBe('unclosed ` tick');
  });

  it('reads wikilinks', () => {
    expect(inline('see [[Note]]')).toBe('see <a wiki="Note">Note</a>');
    expect(inline('[[Folder/Note|shown]]')).toBe('<a wiki="Folder/Note">shown</a>');
    expect(inline('[[Note#Heading]]')).toBe('<a wiki="Note#Heading">Note \u203a Heading</a>');
    expect(inline('[[#Local heading]]')).toBe('<a wiki="#Local heading">Local heading</a>');
    expect(inline('[[Note#^abc123]]')).toBe('<a wiki="Note#^abc123">Note \u203a abc123</a>');
    expect(inline('[[my_note_name]] and [[a*b*c]]')).toBe(
      '<a wiki="my_note_name">my_note_name</a> and <a wiki="a*b*c">a*b*c</a>',
    );
    expect(inline('**[[Note]]**')).toBe('<b><a wiki="Note">Note</a></b>');
    expect(inline('[[unclosed')).toBe('[[unclosed');
    expect(inline('[[]]')).toBe('[[]]');
  });

  it('reads Markdown links', () => {
    expect(inline('[site](https://example.com/a_b_c)')).toBe('<a external="https://example.com/a_b_c">site</a>');
    expect(inline('[**bold** text](https://x.org "title")')).toBe('<a external="https://x.org"><b>bold</b> text</a>');
    expect(inline('[note](Folder/My%20Note.md#Part)')).toBe('<a internal="Folder/My Note.md#Part">note</a>');
    expect(inline('[spaced](<My Note.md>)')).toBe('<a internal="My Note.md">spaced</a>');
    expect(inline('[wiki](https://en.wikipedia.org/wiki/A_(b))')).toBe(
      '<a external="https://en.wikipedia.org/wiki/A_(b)">wiki</a>',
    );
    expect(inline('[not a link] (x) and [nor this]')).toBe('[not a link] (x) and [nor this]');
    expect(inline('[a [nested] b](x.md)')).toBe('<a internal="x.md">a [nested] b</a>');
  });

  it('reads bare and bracketed addresses', () => {
    expect(inline('go to https://example.com/path?q=1, then')).toBe(
      'go to <a external="https://example.com/path?q=1">https://example.com/path?q=1</a>, then',
    );
    expect(inline('(see https://example.com/a)')).toBe(
      '(see <a external="https://example.com/a">https://example.com/a</a>)',
    );
    expect(inline('<https://example.com> and <mailto:me@example.com>')).toBe(
      '<a external="https://example.com">https://example.com</a> and <a external="mailto:me@example.com">me@example.com</a>',
    );
    expect(inline('xhttp://not')).toBe('xhttp://not');
  });

  it('reads embeds', () => {
    expect(inline('![[photo.png]]')).toBe('<embed wiki="photo.png">');
    expect(inline('![[photo.png|300]]')).toBe('<embed wiki="photo.png">');
    expect(inline('![[photo.png|A caption]]')).toBe('<embed wiki="photo.png" alt="A caption">');
    expect(inline('![[Note#Section]]')).toBe('<embed wiki="Note#Section">');
    expect(inline('![alt text](img/pic%201.png)')).toBe('<embed internal="img/pic 1.png" alt="alt text">');
    expect(inline('![logo|100](https://example.com/logo.png)')).toBe(
      '<embed external="https://example.com/logo.png" alt="logo">',
    );
    expect(inline('wow! [not embed]')).toBe('wow! [not embed]');
  });

  it('reads tags but not headings, numbers or anchors', () => {
    expect(inline('#todo and #project/alpha-1 (#nested) #日本語')).toBe(
      '<tag>todo</tag> and <tag>project/alpha-1</tag> (<tag>nested</tag>) <tag>日本語</tag>',
    );
    expect(inline('issue #123 and a#b and # alone')).toBe('issue #123 and a#b and # alone');
  });

  it('hides comments', () => {
    expect(inline('before %%hidden **stuff**%% after')).toBe('before  after');
    expect(inline('visible %%unclosed hides the rest')).toBe('visible ');
    expect(inline('50% and 100%')).toBe('50% and 100%');
  });

  it('handles escapes, entities, breaks and HTML', () => {
    expect(inline('\\*not italic\\* and \\[\\[not a link\\]\\] and \\#notag')).toBe(
      '*not italic* and [[not a link]] and #notag',
    );
    expect(inline('a &amp; b &lt;tag&gt; &#233; &#x1F600; &bogus; &nbsp;.')).toBe('a & b <tag> é 😀 &bogus; \u00a0.');
    expect(inline('line one  \nline two\\\nline three')).toBe('line one<br>line two<br>line three');
    expect(inline('a<br>b<br/>c <u>under</u> <span style="x">s</span>')).toBe('a<br>b<br>c under s');
    expect(inline('a < b and c > d')).toBe('a < b and c > d');
    expect(inline('C:\\path\\file')).toBe('C:\\path\\file');
  });

  it('reads footnote marks and inline maths', () => {
    expect(inline('claim[^1] and[^note]')).toBe('claim<fn>1</fn> and<fn>note</fn>');
    expect(inline('energy $E=mc^2$ is')).toBe('energy <code>E=mc^2</code> is');
    expect(inline('costs $5 and $10 today')).toBe('costs $5 and $10 today');
  });

  it('gives the plain text of a line', () => {
    expect(inlineText(parseInline('**Bold** [[Note|alias]] `code` #tag ![[img.png|cap]]'))).toBe(
      'Bold alias code #tag cap',
    );
  });
});

describe('blocks', () => {
  it('reads headings, paragraphs and rules', () => {
    expect(
      blocks('# Title\n\nFirst line\nsecond line\n\n## Sub ##\n---\n#notheading\n\nSetext\n===\n\nOther\n---\n'),
    ).toEqual([
      'h1 Title',
      'p First line<br>second line',
      'h2 Sub',
      'rule',
      'p <tag>notheading</tag>',
      'h1 Setext',
      'h2 Other',
    ]);
  });

  it('reads nested lists, numbers and tasks', () => {
    expect(
      blocks(
        [
          '- one',
          '- two',
          '    - nested with tab-width indent',
          '        1. deep first',
          '        2. deep second',
          '    - back',
          '- [ ] open task',
          '- [x] done task',
          '- [/] half done',
          '* star',
          '+ plus',
          '3) three',
        ].join('\n'),
      ),
    ).toEqual([
      '- one',
      '- two',
      '  - nested with tab-width indent',
      '    1. deep first',
      '    2. deep second',
      '  - back',
      '[ ] open task',
      '[x] done task',
      '[x] half done',
      '- star',
      '- plus',
      '3. three',
    ]);
  });

  it('reads tab-indented lists the way Obsidian writes them', () => {
    expect(blocks('- a\n\t- b\n\t\t- c\n\t- d\n- e')).toEqual(['- a', '  - b', '    - c', '  - d', '- e']);
  });

  it('joins wrapped list lines and keeps loose lists together', () => {
    expect(blocks('- first line\n  continues here\n- second\n\n- third after a gap\n\nparagraph')).toEqual([
      '- first line<br>continues here',
      '- second',
      '- third after a gap',
      'p paragraph',
    ]);
  });

  it('records the source line of every task', () => {
    const doc = parseMarkdown('---\ntitle: x\n---\n# H\n\n- [ ] a\n- [x] b\n> - [ ] quoted\n');
    const lines: number[] = [];
    const visit = (list: Block[]) => {
      for (const block of list) {
        if (block.type === 'item') {
          lines.push(block.line);
        } else if (block.type === 'quote' || block.type === 'callout') {
          visit(block.blocks);
        }
      }
    };
    visit(doc.blocks);
    expect(lines).toEqual([5, 6, 7]);
  });

  it('reads fenced code without interpreting it', () => {
    expect(blocks('```js\nconst a = "**x**";\n# not a heading\n```\nafter')).toEqual([
      'code(js) "const a = \\"**x**\\";\\n# not a heading"',
      'p after',
    ]);
    expect(blocks('~~~\ntilde\n~~~')).toEqual(['code() "tilde"']);
    expect(blocks('````md\n```\ninner fence\n```\n````')).toEqual(['code(md) "```\\ninner fence\\n```"']);
    expect(blocks('```\nnever closed\nstill code')).toEqual(['code() "never closed\\nstill code"']);
    expect(blocks('- item\n  ```py\n  x = 1\n  ```')).toEqual(['- item', 'code(py) "x = 1"']);
  });

  it('reads quotes and callouts, nested too', () => {
    expect(blocks('> quoted **text**\n> second line\n>\n> - item in quote\n\nafter')).toEqual([
      'quote',
      '  p quoted <b>text</b><br>second line',
      '  - item in quote',
      'p after',
    ]);
    expect(blocks('> [!note] Remember *this*\n> Body text\n> > [!warning]- Inner\n> > careful')).toEqual([
      'callout(note) Remember <i>this</i>',
      '  p Body text',
      '  callout(warning) Inner',
      '    p careful',
    ]);
    expect(blocks('> [!TIP]\n> no title')).toEqual(['callout(tip) ', '  p no title']);
  });

  it('reads tables', () => {
    expect(
      blocks(
        [
          '| Name | Qty | Note |',
          '|:-----|----:|:----:|',
          '| **Pen** | 2 | `a|b` |',
          '| [[Page\\|alias]] | 10 | x \\| y |',
          '| short |',
          '',
          'after',
        ].join('\n'),
      ),
    ).toEqual([
      'table Name | Qty | Note [left,right,center]',
      '  row <b>Pen</b> | 2 | <code>a|b</code>',
      '  row <a wiki="Page">alias</a> | 10 | x | y',
      '  row short |  | ',
      'p after',
    ]);
    expect(blocks('a | b\n--|--\n1 | 2')).toEqual(['table a | b [,]', '  row 1 | 2']);
    expect(blocks('not | a table\njust text')).toEqual(['p not | a table<br>just text']);
  });

  it('hides comment blocks and reads maths blocks', () => {
    expect(
      blocks('shown\n\n%%\nhidden\nlines\n%%\n\nalso shown\n%% one-line comment %%\n<!--\nhtml\n-->\nend'),
    ).toEqual(['p shown', 'p also shown', 'p end']);
    expect(blocks('$$\nx = 1\n$$\n$$y=2$$')).toEqual(['code(math) "x = 1"', 'code(math) "y=2"']);
  });

  it('reads footnotes', () => {
    expect(blocks('text[^1]\n\n[^1]: The *note*.')).toEqual(['p text<fn>1</fn>', 'footnote 1: The <i>note</i>.']);
  });

  it('copes with Windows line endings and a byte order mark', () => {
    expect(blocks('\ufeff# Title\r\n\r\n- [ ] task\r\ntext\r\n')).toEqual(['h1 Title', '[ ] task<br>text']);
  });
});

describe('properties', () => {
  it('reads the front matter Obsidian writes', () => {
    const doc = parseMarkdown(
      '---\ntitle: "My note"\ntags:\n  - one\n  - two\naliases: [a, "b c"]\ncreated: 2026-12-24\nempty:\n# comment\n---\n# Body',
    );
    expect(doc.properties).toEqual([
      {key: 'title', value: 'My note'},
      {key: 'tags', value: 'one, two'},
      {key: 'aliases', value: 'a, b c'},
      {key: 'created', value: '2026-12-24'},
      {key: 'empty', value: ''},
    ]);
    expect(outline(doc.blocks)).toEqual(['h1 Body']);
  });

  it('treats an unclosed fence as ordinary text', () => {
    const doc = parseMarkdown('---\nnot front matter\n\ntext');
    expect(doc.properties).toBeNull();
    expect(outline(doc.blocks)).toEqual(['rule', 'p not front matter', 'p text']);
  });

  it('only looks at the very top of the note', () => {
    expect(parseMarkdown('text\n---\na: b\n---').properties).toBeNull();
  });

  it('keeps going on YAML it does not understand', () => {
    expect(parseProperties('a: 1\n  nested: thing\nb: |\n  long\n  text\n: odd')).toEqual([
      {key: 'a', value: '1 nested: thing'},
      {key: 'b', value: 'long text : odd'},
    ]);
  });
});

describe('outline and anchors', () => {
  const source = '# One\n\ntext ^para1\n\n## Two: the *second*\n\n- item ^blk-2\n\n### Three\n';
  const doc = parseMarkdown(source);

  it('lists the headings', () => {
    expect(outlineOf(doc)).toEqual([
      {level: 1, text: 'One', block: 0},
      {level: 2, text: 'Two: the second', block: 2},
      {level: 3, text: 'Three', block: 4},
    ]);
  });

  it('finds a heading or block a link points at', () => {
    expect(findAnchor(doc, 'Two the second')).toBe(2);
    expect(findAnchor(doc, 'two: THE second')).toBe(2);
    expect(findAnchor(doc, 'One#Three')).toBe(4);
    expect(findAnchor(doc, '^blk-2', source)).toBe(3);
    expect(findAnchor(doc, '^para1', source)).toBe(1);
    expect(findAnchor(doc, 'Missing')).toBe(-1);
    expect(findAnchor(doc, '')).toBe(-1);
  });
});

describe('robustness', () => {
  function prng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it('never throws on arbitrary input', () => {
    const pieces = [
      '*',
      '**',
      '_',
      '__',
      '~~',
      '==',
      '`',
      '```',
      '[',
      ']',
      '[[',
      ']]',
      '(',
      ')',
      '!',
      '#',
      '>',
      '-',
      '|',
      '\n',
      '\n\n',
      ' ',
      '\t',
      '\\',
      '%%',
      '$',
      '$$',
      '<',
      '>',
      '&',
      '^',
      ':',
      '---',
      '===',
      '1.',
      '[ ]',
      '[x]',
      'word',
      'http://x.y',
      '[!note]',
      'é',
      '😀',
      '\r\n',
      '\ufeff',
      '<!--',
      '-->',
      '<br>',
      '&amp;',
      '[^1]',
    ];
    const random = prng(42);
    for (let round = 0; round < 3000; round++) {
      let text = '';
      const length = 1 + Math.floor(random() * 40);
      for (let k = 0; k < length; k++) {
        text += pieces[Math.floor(random() * pieces.length)];
      }
      const doc = parseMarkdown(text);
      expect(Array.isArray(doc.blocks)).toBe(true);
      // Everything it produced can be walked and turned back into text.
      outline(doc.blocks);
    }
  });

  const pathological: Array<[string, string]> = [
    ['asterisks', '*'.repeat(100000)],
    ['spaced asterisks', '* a '.repeat(30000)],
    ['open brackets', '['.repeat(100000)],
    ['open wikilinks', '[['.repeat(50000)],
    ['brackets then one close', '['.repeat(60000) + ']'],
    ['backticks', '` `` '.repeat(30000)],
    ['underscores', '_a '.repeat(40000)],
    ['nested emphasis', '*_'.repeat(20000) + 'x' + '_*'.repeat(20000)],
    ['quote markers', '>'.repeat(50000) + ' deep'],
    ['many quote lines', '> > > > > > > > > x\n'.repeat(5000)],
    ['pipes', '|'.repeat(100000)],
    ['table rows', 'a|b\n-|-\n' + 'x|y\n'.repeat(30000)],
    ['angle brackets', '<'.repeat(100000)],
    ['links without end', '[a]('.repeat(30000)],
    ['links closed once at the very end', '[a]('.repeat(30000) + ')'],
    ['wikilinks closed once at the very end', '[['.repeat(50000) + ']]'],
    ['images without end', '![a](<'.repeat(30000)],
    ['tags', '#a '.repeat(40000)],
    ['comments', '%% a '.repeat(40000)],
    ['dollars', '$a '.repeat(40000)],
    ['equals and tildes', '==a ~~b '.repeat(20000)],
    ['entities', '&amp'.repeat(30000)],
    ['a data address', '![x](data:image/png;base64,' + 'A'.repeat(500000) + ')'],
    ['deep list', Array.from({length: 3000}, (_, i) => ' '.repeat(i * 2) + '- x').join('\n')],
    ['long note', '# Heading\n\nSome **bold** text with a [[Link]] and #tag.\n\n- [ ] task\n\n'.repeat(5000)],
  ];

  it.each(pathological)('stays fast on %s', (_name, text) => {
    const started = Date.now();
    const doc = parseMarkdown(text);
    const elapsed = Date.now() - started;
    if (process.env.SHOW_TIMINGS) {
      console.log(_name + ': ' + elapsed + ' ms');
    }
    expect(Array.isArray(doc.blocks)).toBe(true);
    // Generous: these take a few milliseconds; a quadratic slip takes minutes.
    expect(elapsed).toBeLessThan(2000);
  });
});
