/**
 * Markdown language for the note editor (CodeMirror 6): CommonMark + GFM (tables, task lists,
 * strikethrough, autolinks) plus the Obsidian syntax the notes use: `[[wiki links]]`,
 * `![[embeds]]` and `==highlight==`. Built on @lezer/markdown directly (no HTML/JS sub-languages).
 */
import { defineLanguageFacet, Language, languageDataProp } from '@codemirror/language';
import { GFM, parser as baseParser, type DelimiterType, type MarkdownConfig } from '@lezer/markdown';

const WIKI_BODY = /^([^\]\n|#]*)(#[^\]\n|]*)?(?:\|[^\]\n]*)?\]\]/;

/** `[[Target#Heading|Alias]]` → WikiLink, `![[file.jpg|300]]` → Embed. Marks are the brackets. */
const WikiLinks: MarkdownConfig = {
  defineNodes: [{ name: 'WikiLink' }, { name: 'Embed' }, { name: 'WikiMark' }],
  parseInline: [{
    name: 'WikiLink',
    parse(cx, next, pos) {
      const embed = next === 33 /* ! */;
      if (embed ? cx.char(pos + 1) !== 91 || cx.char(pos + 2) !== 91 : next !== 91 /* [ */ || cx.char(pos + 1) !== 91) return -1;
      const open = pos + (embed ? 3 : 2);
      const m = WIKI_BODY.exec(cx.slice(open, cx.end));
      // `[[#Heading]]` links within the note; `[[]]` is no link.
      if (!m || (!m[1]!.trim() && !m[2]?.slice(1).trim())) return -1;
      const end = open + m[0].length;
      return cx.addElement(cx.elt(embed ? 'Embed' : 'WikiLink', pos, end, [cx.elt('WikiMark', pos, open), cx.elt('WikiMark', end - 2, end)]));
    },
    before: 'Link',
  }],
};

const HighlightDelim: DelimiterType = { resolve: 'Highlight', mark: 'HighlightMark' };

/** `==text==` (Obsidian highlight), parsed like GFM strikethrough. */
const Highlight: MarkdownConfig = {
  defineNodes: [{ name: 'Highlight' }, { name: 'HighlightMark' }],
  parseInline: [{
    name: 'Highlight',
    parse(cx, next, pos) {
      if (next !== 61 /* = */ || cx.char(pos + 1) !== 61 || cx.char(pos + 2) === 61) return -1;
      const before = cx.slice(pos - 1, pos);
      const after = cx.slice(pos + 2, pos + 3);
      return cx.addDelimiter(HighlightDelim, pos, pos + 2, !/\s|^$/.test(after), !/\s|^$/.test(before));
    },
    after: 'Emphasis',
  }],
};

const data = defineLanguageFacet({ commentTokens: { block: { open: '<!--', close: '-->' } } });

export const markdownParser = baseParser.configure([GFM, WikiLinks, Highlight, { props: [languageDataProp.add({ Document: data })] }]);

export const noteMarkdown = new Language(data, markdownParser, [], 'markdown');
