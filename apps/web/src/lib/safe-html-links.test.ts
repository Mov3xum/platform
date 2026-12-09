import test from 'node:test';
import assert from 'node:assert/strict';
import { inlineMarkdown, chatMarkdownToHtml } from './safe-html';

test('inlineMarkdown: markdown-länk med http(s) blir <a> med noopener', () => {
  const html = inlineMarkdown('Se [SCB](https://www.scb.se/a?b=1&c=2) för mer.');
  assert.match(html, /<a href="https:\/\/www\.scb\.se\/a\?b=1&amp;c=2" class="[^"]+" target="_blank" rel="noopener noreferrer">SCB<\/a>/);
  assert.doesNotMatch(html, /\[SCB\]/);
});

test('inlineMarkdown: naken URL blir länk, avslutande skiljetecken lämnas utanför', () => {
  const html = inlineMarkdown('Källa: https://vinnova.se/utlysningar/x.');
  assert.match(html, /<a href="https:\/\/vinnova\.se\/utlysningar\/x"[^>]*>https:\/\/vinnova\.se\/utlysningar\/x<\/a>\./);
});

test('inlineMarkdown: javascript:/data:-länkar blir aldrig <a>', () => {
  const js = inlineMarkdown('[klicka](javascript:alert(1))');
  assert.doesNotMatch(js, /<a /);
  assert.match(js, /\[klicka\]\(javascript:alert\(1\)\)/);
  const data = inlineMarkdown('data:text/html,<b>x</b>');
  assert.doesNotMatch(data, /<a /);
  assert.match(data, /&lt;b&gt;/);
});

test('inlineMarkdown: URL-text escapas — inget attribut-utbrott', () => {
  const html = inlineMarkdown('https://x.se/"onmouseover="alert(1)');
  assert.doesNotMatch(html, /onmouseover="alert/);
  // Länken stannar före det escapade citattecknet; resten är ren text.
  assert.match(html, /<a href="https:\/\/x\.se\/"[^>]*>https:\/\/x\.se\/<\/a>&quot;onmouseover=&quot;alert\(1\)/);
});

test('chatMarkdownToHtml: länkar fungerar i punktlistor', () => {
  const html = chatMarkdownToHtml('Källor:\n- SCB — https://scb.se/x\n- Vinnova — https://vinnova.se');
  assert.equal((html.match(/<a href=/g) || []).length, 2);
});

test('chatMarkdownToHtml: källnummer blir länk till källan — bara kända nummer', () => {
  const citations = [
    { n: 1, url: 'https://scb.se/a?b=1&c=2', title: 'SCB "statistik"' },
    { n: 3, url: 'https://vinnova.se/x' }
  ];
  const html = chatMarkdownToHtml('Fler bolag [1]. Två källor [1, 3]. Okänd [2]. År [2024].', { citations });
  assert.equal((html.match(/class="mx-cite/g) || []).length, 3);
  assert.match(html, /<a href="https:\/\/scb\.se\/a\?b=1&amp;c=2" class="mx-cite[^"]*" target="_blank" rel="noopener noreferrer" title="Källa 1: SCB &quot;statistik&quot;"[^>]*>1<\/a>/);
  // Ett nummer utan källa och ett årtal lämnas som text.
  assert.match(html, /Okänd \[2\]/);
  assert.match(html, /År \[2024\]/);
});

test('chatMarkdownToHtml: källnummer rör inte markdown-länkar, och osäkra adresser blir aldrig länk', () => {
  const html = chatMarkdownToHtml('Se [1](https://x.se) och [1].', {
    citations: [{ n: 1, url: 'javascript:alert(1)' }]
  });
  assert.match(html, /<a href="https:\/\/x\.se"[^>]*>1<\/a>/);
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /och \[1\]\./);
  // Utan källor är hakparenteser alltid ren text.
  assert.doesNotMatch(chatMarkdownToHtml('Bara text [1].'), /mx-cite/);
});

test('chatMarkdownToHtml: källnummer direkt efter en adress hamnar inte i länken', () => {
  const html = chatMarkdownToHtml('Se https://scb.se[2] och `kod`.', {
    citations: [{ n: 2, url: 'https://scb.se/x' }]
  });
  assert.match(html, /<a href="https:\/\/scb\.se"[^>]*>https:\/\/scb\.se<\/a><a href="https:\/\/scb\.se\/x" class="mx-cite/);
  assert.doesNotMatch(html, /\u0001/);
});
