import { load } from 'cheerio';
import { raw } from 'hono/html';
import { renderToString } from 'hono/jsx/dom/server';
import pMap from 'p-map';

import { config } from '@/config';
import type { Route } from '@/types';
import cache from '@/utils/cache';
import got from '@/utils/got';
import MarkdownIt from '@/utils/markdown-it';
import { getRouteLimit } from '@/utils/route-limit';
import { parseDate } from '@/utils/time';

const md = MarkdownIt({
    html: true,
});

const imageUrlRoot = 'https://img.hellogithub.com';

const formatCount = (count: number) => count?.toLocaleString() ?? '0';

const renderVolume = (data) =>
    renderToString(
        <>
            {data?.map((category) => (
                <div>
                    <h2>{category.category_name}</h2>
                    {category.items?.map((item) => (
                        <div>
                            <h3>
                                <a href={item.github_url}>{item.name}</a>
                            </h3>
                            <p>
                                ⭐ {formatCount(item.stars)} · Fork {formatCount(item.forks)} · Watch {formatCount(item.watch)}
                            </p>
                            <p>{item.description ? raw(md.render(item.description)) : null}</p>
                            {item.image_path ? (
                                <figure>
                                    <img src={`${imageUrlRoot}${item.image_path}`} alt={item.name} />
                                </figure>
                            ) : null}
                        </div>
                    ))}
                </div>
            ))}
        </>
    );

export const route: Route = {
    path: '/volume',
    example: '/hellogithub/volume',
    name: '月刊',
    maintainers: ['moke8', 'nczitzk', 'CaoMeiYouRen'],
    handler,
};

async function handler(ctx) {
    const limit = getRouteLimit(ctx, 10);
    const candidateLimit = ctx.req.query('sorted') === 'false' ? limit : Math.max(10, limit);
    const rootUrl = 'https://hellogithub.com';
    const apiUrl = 'https://api.hellogithub.com/v1/periodical/';

    const periodicalResponse = await got({
        method: 'get',
        url: apiUrl,
    });
    const volumes: Array<{ num: number; lastmod: string }> = periodicalResponse.data.volumes.slice(0, candidateLimit);

    const items = await pMap(
        volumes,
        async (volume) => {
            const current = volume.num;
            const currentUrl = `${rootUrl}/periodical/volume/${current}`;
            const key = `hellogithub:volume-layout-3:${currentUrl}`;
            return await cache.tryGet(
                key,
                async () => {
                    const buildResponse = await got({
                        method: 'get',
                        url: currentUrl,
                    });

                    const $ = load(buildResponse.data);

                    const text = $('#__NEXT_DATA__').text();
                    const response = JSON.parse(text);
                    const data = response.props;
                    const id = data.pageProps.volume.current_num;
                    return {
                        title: `《HelloGitHub》第 ${id} 期`,
                        link: `${rootUrl}/periodical/volume/${id}`,
                        description: renderVolume(data.pageProps.volume.data),
                        pubDate: parseDate(data.pageProps.volume.publish_at, 8),
                    };
                },
                config.cache.routeExpire,
                false
            );
        },
        { concurrency: 3 }
    );

    return {
        title: 'HelloGithub - 月刊',
        link: 'https://hellogithub.com/periodical',
        item: items,
    };
}
