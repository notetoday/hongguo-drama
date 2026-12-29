const assert = require('node:assert/strict');
const axios = require('axios');
const { fetchEpisodeComments, clearEpisodeCommentsCache } = require('./episode-comments');

const seriesId = '7503745441910017049';
let sequence = 0;
let postCalls = [];

function nextEpisodeId() {
  sequence += 1;
  return `750378057454112${String(1000 + sequence)}`;
}

function appPayload({ group, book, rows = [], total = 1000, hasMore = true, cursor = null, code = 0 }) {
  return {
    BaseResp: { StatusCode: 0, StatusMessage: 'success' },
    code,
    message: code === 0 ? '请求成功' : '参数错误',
    data: {
      common_list_info: {
        total,
        has_more: hasMore,
        ...(cursor ? { cursor: JSON.stringify(cursor) } : {}),
      },
      data_list: rows,
      extra: {},
    },
  };
}

function row(id, text, {
  group, book = seriesId, status = 1, user = '测试用户',
  avatar = 'https://img.example/avatar.jpg', digg = 3, timestamp = 1700000000,
} = {}) {
  return {
    comment: {
      comment_id: id,
      common: {
        comment_type: 0,
        content: { text },
        create_timestamp: timestamp,
        group_id: group,
        status,
        user_info: { base_info: { user_name: user, user_avatar: avatar } },
      },
      expand: { book_id: book },
      stat: { digg_count: digg, reply_count: 1 },
      user_action: {},
    },
    data_type: 0,
  };
}

function respondingPost(handler) {
  return async (url, body, config) => {
    const parsed = JSON.parse(body);
    postCalls.push({ url, body: parsed, config });
    const payload = handler(parsed, postCalls.length);
    if (payload instanceof Error) throw payload;
    return { status: 200, data: JSON.stringify(payload) };
  };
}

function publicPage(sid, vid) {
  const review = {
    content: '公开评论',
    user_name: '公开用户',
    user_avatar: 'http://img.example/public.jpg',
    create_time: '1796256728',
    digg_count: '7',
  };
  return {
    data: `window._ROUTER_DATA=${JSON.stringify({ loaderData: { player: {
      seriesDetail: { series_id: sid }, vid, episodeSocialInfo: {
        reviews: { total_count: '500', reviews: [review] },
      },
    } } })};`,
  };
}

function usePublicFallback() {
  axios.get = async (url, options) => {
    assert.match(url, new RegExp(`^https://hongguoduanju.com/player/${seriesId}/[0-9]+$`));
    assert.equal(options.headers.Cookie, undefined);
    const vid = url.split('/').pop();
    return publicPage(seriesId, vid);
  };
}

(async () => {
  clearEpisodeCommentsCache();
  postCalls = [];
  for (const invalid of [null, {}, { seriesId, episodeId: '../other' }, { seriesId, episodeId: '7503780574541122622', cursor: 'next' },
    { seriesId, episodeId: '7503780574541122622', limit: 0 }, { seriesId, episodeId: '7503780574541122622', limit: 31 }]) {
    const result = await fetchEpisodeComments({ ...invalid, post: async () => { throw new Error('must not request'); } });
    assert.equal(result.success, false);
  }
  assert.equal(postCalls.length, 0, 'invalid ids/cursors must not reach the comment API');

  const episodeId = nextEpisodeId();
  const firstCursor = { session_id: 'session-1', offset: 2 };
  const post = respondingPost((body, call) => {
    if (call === 1) return appPayload({ group: episodeId, rows: [row('c1', '第一条', { group: episodeId }), row('c2', '第二条', { group: episodeId }), row('cs', '系列评论', { group: seriesId })], cursor: firstCursor });
    return appPayload({ group: episodeId, rows: [row('c3', '第三条', { group: episodeId })], hasMore: false });
  });
  const first = await fetchEpisodeComments({ seriesId, episodeId, limit: 30, post });
  assert.equal(first.success, true);
  assert.equal(first.series_id, seriesId);
  assert.equal(first.episode_id, episodeId);
  assert.equal(first.items.length, 3, 'series-level comments in an episode list must be accepted');
  assert.deepEqual(Object.keys(first.items[0]).sort(), ['author', 'avatar', 'content', 'created_at', 'id', 'likes']);
  assert.equal(first.items[0].content, '第一条');
  assert.equal(first.items[0].author, '测试用户');
  assert.equal(first.items[0].avatar, 'https://img.example/avatar.jpg');
  assert.equal(first.items[0].likes, 3);
  assert.equal(first.items[0].created_at, 1700000000000);
  assert.equal(first.total, 1000);
  assert.equal(first.has_more, true);
  assert.equal(first.next_cursor, JSON.stringify(firstCursor));
  assert.equal(first.source_limited, false);
  assert.equal(first.notice, '');
  assert.equal(postCalls[0].body.comment_source, 4);
  assert.equal(postCalls[0].body.server_channel, 18);
  assert.equal(postCalls[0].body.comment_type, 4);
  assert.equal(postCalls[0].body.count, 30);
  assert.equal(postCalls[0].body.cursor, '');
  assert.equal(postCalls[0].body.business_param.book_id, seriesId);
  assert.match(postCalls[0].url, new RegExp(`/novel/commentapi/comment/list/${episodeId}/v1/`));

  const second = await fetchEpisodeComments({ seriesId, episodeId, limit: 30, cursor: first.next_cursor, post });
  assert.equal(second.items.length, 1);
  assert.equal(second.items[0].content, '第三条');
  assert.equal(second.has_more, false);
  assert.equal(second.next_cursor, null);
  assert.equal(postCalls[1].body.cursor, first.next_cursor);

  const beforeCache = postCalls.length;
  const cached = await fetchEpisodeComments({ seriesId, episodeId, limit: 30, post });
  assert.deepEqual(cached.items, first.items);
  assert.equal(postCalls.length, beforeCache, 'successful pages must be cached');
  clearEpisodeCommentsCache();
  await fetchEpisodeComments({ seriesId, episodeId, limit: 30, post });
  assert.equal(postCalls.length, beforeCache + 1, 'clearing the cache must force a new request');

  clearEpisodeCommentsCache();
  const staleEpisode = nextEpisodeId();
  const staleCursor = { session_id: 'session-stale', offset: 0 };
  const stale = await fetchEpisodeComments({
    seriesId, episodeId: staleEpisode, limit: 30,
    post: respondingPost(() => appPayload({
      group: staleEpisode, rows: [row('s1', '重复游标', { group: staleEpisode })], cursor: staleCursor,
    })),
  });
  assert.equal(stale.has_more, false);
  assert.equal(stale.next_cursor, null, 'a non-advancing cursor must not be offered again');

  clearEpisodeCommentsCache();
  const mismatchEpisode = nextEpisodeId();
  usePublicFallback();
  const mismatch = await fetchEpisodeComments({
    seriesId, episodeId: mismatchEpisode, limit: 30,
    post: respondingPost(() => appPayload({
      group: mismatchEpisode,
      rows: [row('m1', '错剧评论', { group: mismatchEpisode, book: '7500000000000000000' })],
      hasMore: false,
    })),
  });
  assert.equal(mismatch.success, true);
  assert.equal(mismatch.source_limited, true, 'a mismatched group/book must fall back to the public preview');
  assert.equal(mismatch.items[0].content, '公开评论');
  assert.match(mismatch.notice, /部分评论/);

  clearEpisodeCommentsCache();
  const failedEpisode = nextEpisodeId();
  usePublicFallback();
  const failed = await fetchEpisodeComments({
    seriesId, episodeId: failedEpisode, limit: 30,
    post: async () => { throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); },
  });
  assert.equal(failed.success, true);
  assert.equal(failed.source_limited, true);
  assert.equal(failed.total, 500);
  assert.equal(failed.items.length, 1);
  assert.equal(failed.items[0].author, '公开用户');
  assert.equal(failed.items[0].likes, 7);
  assert.equal(failed.next_cursor, null);
  assert.equal(failed.has_more, false);

  clearEpisodeCommentsCache();
  const emptyEpisode = nextEpisodeId();
  const empty = await fetchEpisodeComments({
    seriesId, episodeId: emptyEpisode, limit: 30,
    post: respondingPost(() => appPayload({ group: emptyEpisode, rows: [], total: 0, hasMore: false })),
  });
  assert.equal(empty.success, true);
  assert.equal(empty.items.length, 0);
  assert.equal(empty.total, 0);
  assert.equal(empty.source_limited, false, 'an empty official page is a valid result, not a fallback');

  clearEpisodeCommentsCache();
  const sharedEpisode = nextEpisodeId();
  const sharedPost = respondingPost(() => appPayload({
    group: sharedEpisode,
    rows: Array.from({ length: 30 }, (_, index) => row(`shared-${index}`, `共享评论${index}`, { group: sharedEpisode })),
    total: 1234,
    hasMore: false,
  }));
  const countPage = await fetchEpisodeComments({ seriesId, episodeId: sharedEpisode, limit: 1, post: sharedPost });
  assert.equal(countPage.total, 1234);
  assert.equal(postCalls[postCalls.length - 1].body.count, 30, 'count requests fetch the full shared page');
  const callsBeforeList = postCalls.length;
  const listPage = await fetchEpisodeComments({ seriesId, episodeId: sharedEpisode, limit: 30, post: sharedPost });
  assert.equal(listPage.items.length, 30);
  assert.equal(postCalls.length, callsBeforeList, 'comment list reuses the cached first page from count lookup');

  clearEpisodeCommentsCache();
  const slowEpisode = nextEpisodeId();
  usePublicFallback();
  let releaseSlow;
  const slowStarted = Date.now();
  const slow = await fetchEpisodeComments({
    seriesId, episodeId: slowEpisode, limit: 30,
    allowFallbackDelay: true, fallbackDelayMs: 40,
    post: () => new Promise((resolve) => { releaseSlow = resolve; }),
  });
  assert.equal(slow.success, true);
  assert.equal(slow.source_limited, true);
  assert.equal(slow.items[0].content, '公开评论');
  assert.ok(Date.now() - slowStarted < 1500, 'slow official response must race the public preview');
  if (releaseSlow) releaseSlow({ status: 200, data: '{}' });

  clearEpisodeCommentsCache();
  const failedFastEpisode = nextEpisodeId();
  usePublicFallback();
  let failFastCalls = 0;
  const failedFast = await fetchEpisodeComments({
    seriesId, episodeId: failedFastEpisode, limit: 30,
    allowFallbackDelay: true, fallbackDelayMs: 40,
    post: async () => { failFastCalls += 1; throw new Error('boom'); },
  });
  assert.equal(failedFast.success, true);
  assert.equal(failedFast.source_limited, true);
  assert.ok(failFastCalls >= 1);
  assert.equal(failedFast.items[0].content, '公开评论');

  console.log('episode comments: validation, official pagination, cursor guards, cache and public fallback passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
