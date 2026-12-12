import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import { load } from 'cheerio';
import { FetchError } from 'ofetch';
import pMap from 'p-map';
import { chromium } from 'patchright';

import { config } from '@/config';
import CaptchaError from '@/errors/types/captcha';
import type { DataItem, Route } from '@/types';
import { ViewType } from '@/types';
import cache from '@/utils/cache';
import ofetch from '@/utils/ofetch';
import { limitContentLength, limitNavigation } from '@/utils/playwright-utils';
import { parseDate } from '@/utils/time';

const loginBrowserProfileDirectory = path.resolve(process.cwd(), '../.browser-profiles/login-browser');

export const route: Route = {
    path: '/watch/:interestId',
    categories: ['shopping'],
    view: ViewType.Articles,
    example: '/smzdm/watch/a98483g',
    parameters: { interestId: '兴趣 ID，可在 www.smzdm.com/watch 的 interest_id 参数中查看' },
    features: {
        requirePuppeteer: true,
        antiCrawler: false,
        supportBT: false,
        supportPodcast: false,
        supportScihub: false,
    },
    radar: [
        {
            source: ['www.smzdm.com/watch'],
            target: '/watch/:interestId',
        },
    ],
    name: '兴趣关注',
    maintainers: ['yaotutu'],
    handler,
};

interface WatchRow {
    article_url?: string;
    article_title?: string;
    article_content?: string;
    article_pic?: string;
    article_channel_name?: string;
    article_no_format_date?: string;
    article_referrals?: string;
}

interface WatchResponse {
    error_code?: number;
    error_msg?: string;
    data?: {
        title?: string;
        rows?: WatchRow[];
    };
}

async function handler(ctx) {
    const interestId = ctx.req.param('interestId');
    const link = `https://www.smzdm.com/watch/?interest_id=${encodeURIComponent(interestId)}`;

    // The web page is a Nuxt client-side application. It loads this documented endpoint from its JavaScript bundle.
    const response = await ofetch<WatchResponse>('https://damo.smzdm.com/interest/home_feed', {
        responseType: 'json',
        query: {
            id: interestId,
            f: 'web',
        },
    });
    if (response.error_code !== 0 || !response.data) {
        throw new Error(response.error_msg || `SMZDM interest API error: ${response.error_code}`);
    }

    const list: DataItem[] = (response.data.rows ?? [])
        .filter((row) => row.article_url && row.article_title)
        .map((row) => ({
            title: row.article_title!,
            link: row.article_url!,
            description: `${row.article_pic ? `<img src="${row.article_pic}">` : ''}${row.article_content ?? ''}`,
            image: row.article_pic,
            category: row.article_channel_name,
            author: row.article_referrals,
            pubDate: row.article_no_format_date ? parseDate(row.article_no_format_date, 'YYYY-MM-DD HH:mm:ss', 8) : undefined,
        }));

    await mkdir(loginBrowserProfileDirectory, { recursive: true });
    const context = await chromium.launchPersistentContext(loginBrowserProfileDirectory, {
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
        executablePath: config.chromiumExecutablePath || undefined,
        headless: true,
    });
    context.on('page', limitContentLength);
    context.on('page', limitNavigation);
    const destroy = async () => {
        await context.close();
    };

    const items = await pMap(
        list,
        async (item) => {
            try {
                const detail = await cache.tryGet(`smzdm:watch:article:${item.link}`, async () => {
                    const page = await context.newPage();
                    try {
                        await page.goto(item.link!, { waitUntil: 'domcontentloaded' });
                        const html = await page.content();
                        const $ = load(html);
                        if ($('script[src*="captcha.qq.com/TCaptcha.js"]').length) {
                            throw new CaptchaError(`The article at ${item.link} requires a CAPTCHA.`);
                        }
                        return { description: $('article').html() };
                    } finally {
                        await page.close();
                    }
                });
                return { ...item, description: detail.description ?? item.description };
            } catch (error) {
                if (!(error instanceof FetchError || error instanceof CaptchaError)) {
                    throw error;
                }
                return item;
            }
        },
        { concurrency: 3 }
    );

    await destroy();

    return {
        title: `${response.data.title || interestId} - 什么值得买兴趣关注`,
        link,
        item: items,
    };
}
