const assert = require('node:assert/strict');
const test = require('node:test');
const { normalizeSearchText, searchRelevance, rankSearchResults } = require('./search-relevance');

test('search relevance ranks exact, prefix, and contained titles ahead of tags and partial matches', () => {
  const keyword = '少夫人';
  const items = [
    { title: '京婚越界，宗少请自重', tags: ['都市爱情'], description: '' },
    { title: '少夫人的悠闲日常', tags: [], description: '' },
    { title: '陆家少夫人她不好惹', tags: [], description: '' },
    { title: '少帅，夫人跑路后惊艳上海滩', tags: [], description: '' },
    { title: '少夫人', tags: [], description: '' },
  ];
  const ranked = rankSearchResults(items, keyword);
  assert.deepEqual(ranked.map(item => item.title), [
    '少夫人',
    '少夫人的悠闲日常',
    '陆家少夫人她不好惹',
    '少帅，夫人跑路后惊艳上海滩',
    '京婚越界，宗少请自重',
  ]);
  assert.ok(searchRelevance(ranked[4], keyword) > searchRelevance(ranked[3], keyword));
});

test('search relevance uses normalized titles and tags while keeping ties stable', () => {
  const keyword = '重生';
  const items = [
    { title: '回到高考：白月光不追了', tags: ['重生归来，创业翻身', '青春'], description: '' },
    { title: '未婚妻替人顶罪那天，我没再多嘴', tags: ['年代'], description: '' },
    { title: '重生1984：我靠捡破烂致富', tags: ['年代'], description: '' },
    { title: '重回八零，我不当冤大头', tags: ['年代'], description: '' },
    { title: '分家野熊洞，我赶山致富养妻女', tags: ['年代', '重生'], description: '' },
  ];
  const ranked = rankSearchResults(items, keyword);
  assert.deepEqual(ranked.map(item => item.title), [
    '重生1984：我靠捡破烂致富',
    '回到高考：白月光不追了',
    '分家野熊洞，我赶山致富养妻女',
    '重回八零，我不当冤大头',
    '未婚妻替人顶罪那天，我没再多嘴',
  ]);
});

test('search relevance ignores whitespace, punctuation, and full-width differences', () => {
  assert.equal(normalizeSearchText(' 少夫人：来自东北３ '), '少夫人来自东北3');
  const ranked = rankSearchResults([
    { title: '少夫人 来自东北 3', tags: [] },
    { title: '完全无关', tags: [] },
  ], '少夫人来自东北3');
  assert.equal(ranked[0].title, '少夫人 来自东北 3');
});

test('empty keywords retain the original order', () => {
  const items = [{ title: '甲' }, { title: '乙' }, { title: '丙' }];
  assert.deepEqual(rankSearchResults(items, '   '), items);
  assert.equal(searchRelevance(items[0], ''), 9);
});
