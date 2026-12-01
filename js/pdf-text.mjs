// PDF.js includes spacing within a line, even when it splits that line into
// separate glyph runs. Insert whitespace only when reflowing line breaks.
export function pageParagraphs(items) {
  const paragraphs = [];
  let line = '';
  let paragraph = '';
  function flushParagraph() {
    if (paragraph) paragraphs.push(paragraph);
    paragraph = '';
  }
  function finishLine() {
    const text = line.trim();
    line = '';
    if (!text) {
      flushParagraph();
      return;
    }
    const separator = !paragraph || /[-\u2010]$/u.test(paragraph) ||
      (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(paragraph) &&
       /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) ? '' : ' ';
    paragraph += separator + text;
    if (paragraph.length > 800 || /[.!?。！？][”’"')）]?$/.test(text)) flushParagraph();
  }
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    line += item.str;
    if (item.hasEOL) finishLine();
  }
  if (line) finishLine();
  flushParagraph();
  return paragraphs;
}
