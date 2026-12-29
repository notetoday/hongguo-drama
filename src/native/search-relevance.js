function normalizeSearchText(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}_]+/gu, '');
}

function contiguousMatch(text, keyword) {
  if (!text || !keyword) return 9;
  if (text === keyword) return 0;
  if (text.startsWith(keyword)) return 1;
  if (text.includes(keyword)) return 2;
  return 9;
}

function characterCoverage(text, keyword) {
  if (!text || !keyword) return 0;
  const chars = [...new Set(keyword)];
  if (!chars.length) return 0;
  let hits = 0;
  for (const char of chars) {
    if (text.includes(char)) hits += 1;
  }
  return hits / chars.length;
}

function itemMetaText(item) {
  const tags = Array.isArray(item?.tags) ? item.tags : item?.tags ? [item.tags] : [];
  return normalizeSearchText([...tags, item?.description || ''].join(' '));
}

function searchRelevance(item, keyword) {
  const kw = normalizeSearchText(keyword);
  if (!kw) return 9;
  const title = normalizeSearchText(item?.title ?? item?.series_title);
  const titleMatch = contiguousMatch(title, kw);
  if (titleMatch < 9) return titleMatch;
  const meta = itemMetaText(item);
  if (contiguousMatch(meta, kw) < 9) return 3;
  const titleCoverage = characterCoverage(title, kw);
  if (titleCoverage >= 0.75) return 4;
  if (titleCoverage >= 0.5) return 5;
  const metaCoverage = characterCoverage(meta, kw);
  if (metaCoverage >= 0.75) return 6;
  if (metaCoverage >= 0.5) return 7;
  return 8;
}

function rankSearchResults(items, keyword) {
  return (Array.isArray(items) ? items : [])
    .map((item, index) => ({ item, index, score: searchRelevance(item, keyword) }))
    .sort((left, right) => left.score - right.score || left.index - right.index)
    .map((entry) => entry.item);
}

module.exports = { normalizeSearchText, searchRelevance, rankSearchResults };
