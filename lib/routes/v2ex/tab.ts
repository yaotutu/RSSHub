import { load } from 'cheerio';
import pMap from 'p-map';

import { config } from '@/config';
import type { DataItem, Route } from '@/types';
import { ViewType } from '@/types';
import cache from '@/utils/cache';
import got from '@/utils/got';
import { getRouteLimit } from '@/utils/route-limit';
import { parseDate } from '@/utils/time';

export const route: Route = {
    path: '/tab/:tabid',
    categories: ['bbs'],
    view: ViewType.Articles,
    example: '/v2ex/tab/hot',
    parameters: {
        tabid: 'tab标签ID,在 URL 可以找到',
        comments: '每条主题附带最新评论数，默认 30，0 表示关闭',
    },
    features: {
        requireConfig: false,
        requirePuppeteer: false,
        antiCrawler: false,
        supportBT: false,
        supportPodcast: false,
        supportScihub: false,
    },
    name: '标签',
    maintainers: ['liyefox', 'yaotutu'],
    handler,
};

const DEFAULT_COMMENT_LIMIT = 30;
const COMMENTS_CACHE_SECONDS = 5 * 60;

type V2exReply = {
    id: number;
    content: string;
    content_rendered: string;
    created: number;
    member: {
        username: string;
    };
};

type TopicDetails = Pick<DataItem, 'description' | 'author' | 'pubDate'>;
type ReplyCollection = {
    replies: V2exReply[];
};
type TopicSummary = {
    title: string;
    link: string;
    guid: string;
    category?: string[];
};
type Topic = {
    id: number;
    title: string;
    url: string;
    node?: {
        title?: string;
    };
};

async function handler(ctx) {
    const tabid = ctx.req.param('tabid');
    const host = 'https://v2ex.com';
    const pageUrl = `${host}/?tab=${tabid}`;
    const commentLimit = Math.max(0, Number.parseInt(ctx.req.query('comments') ?? '') || DEFAULT_COMMENT_LIMIT);

    const listApiType = ['hot', 'latest'].includes(tabid) ? tabid : undefined;
    const response = listApiType
        ? await got(`https://www.v2ex.com/api/topics/${listApiType}.json`, {
              headers: {
                  'user-agent': config.ua,
              },
          })
        : await got({
              method: 'get',
              url: pageUrl,
              headers: {
                  'user-agent': config.ua,
              },
          });

    const limit = getRouteLimit(ctx, 10);
    const listDocument = listApiType ? undefined : load(response.data);
    const list: TopicSummary[] = listApiType
        ? (response.data as Topic[]).slice(0, limit).map((topic) => ({
              title: topic.title,
              link: topic.url,
              guid: String(topic.id),
              category: topic.node?.title ? [topic.node.title] : undefined,
          }))
        : listDocument!('span.item_title > a')
              .toArray()
              .slice(0, limit)
              .map((element) => {
                  const link = listDocument!(element);
                  const href = link.attr('href')!.replace(/#.*$/, '');
                  return {
                      title: link.text(),
                      link: `${host}${href}`,
                      guid: href.match(/\/t\/(\d+)/)?.[1] ?? href.split('/').at(-1)!,
                      category: link
                          .closest('.cell')
                          .find('a.node')
                          .toArray()
                          .map((node) => listDocument!(node).text()),
                  };
              });

    const items = await pMap(
        list,
        async (item) => {
            const topicId = item.guid;
            const details = await cache.tryGet<TopicDetails>(`v2ex:tab:article-details:v3:${item.link}`, async () => {
                if (topicId) {
                    const { data } = await got('https://www.v2ex.com/api/topics/show.json', {
                        searchParams: {
                            id: topicId,
                        },
                        headers: {
                            'user-agent': config.ua,
                        },
                    });
                    const topic = Array.isArray(data) ? data[0] : undefined;
                    if (topic) {
                        return {
                            description: topic.content_rendered,
                            author: topic.member?.username,
                            pubDate: parseDate(topic.created, 'X'),
                        };
                    }
                }

                const detailResponse = await got({
                    method: 'get',
                    url: item.link,
                    headers: {
                        'user-agent': config.ua,
                    },
                });
                const $detail = load(detailResponse.data);
                return {
                    description: $detail('div.topic_content').html() ?? undefined,
                    author: $detail('div.header > small > a').text(),
                    pubDate: parseDate($detail('.header small span[title]').attr('title')!),
                };
            });

            const replyCollection =
                commentLimit === 0 || !topicId
                    ? { replies: [] }
                    : await cache.tryGet<ReplyCollection>(
                          `v2ex:tab:topic-replies:v2:${topicId}`,
                          async () => {
                              const { data } = await got('https://www.v2ex.com/api/replies/show.json', {
                                  searchParams: {
                                      topic_id: topicId,
                                  },
                                  headers: {
                                      'user-agent': config.ua,
                                  },
                              });
                              return {
                                  replies: data as V2exReply[],
                              };
                          },
                          COMMENTS_CACHE_SECONDS
                      );
            const replies = replyCollection.replies.slice(-commentLimit);
            const firstReplyFloor = Math.max(replyCollection.replies.length - commentLimit + 1, 1);

            return {
                ...item,
                description: renderDescription(details.description, replies, firstReplyFloor, item.link),
                author: details.author,
                pubDate: details.pubDate,
                updated: replies.length > 0 ? parseDate(replies.at(-1)!.created, 'X') : undefined,
            };
        },
        { concurrency: 3 }
    );

    return {
        title: `V2EX-${tabid}`,
        link: pageUrl,
        description: `V2EX-tab-${tabid}`,
        item: items,
    };
}

function renderDescription(body: string | null | undefined, replies: V2exReply[], firstReplyFloor: number, topicLink: string) {
    const topicHtml = body ?? '';
    if (replies.length === 0) {
        return topicHtml;
    }

    const commentsHtml = replies
        .map((reply, index) => {
            const floor = firstReplyFloor + index;
            const date = Temporal.Instant.fromEpochMilliseconds(reply.created * 1000).toString();
            const replyLink = `${topicLink}#r_${reply.id}`;
            return `<article><header><strong><a href="${replyLink}">#${floor}</a> ${reply.member.username}</strong><time>${date}</time></header>${reply.content_rendered}</article>`;
        })
        .join('');

    return `${topicHtml}<hr /><section><h3>最新评论</h3>${commentsHtml}</section>`;
}
