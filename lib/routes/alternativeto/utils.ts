import ofetch from '@/utils/ofetch';
import { getPlaywrightPage } from '@/utils/playwright';

export const baseURL = 'https://alternativeto.net';

export const get = (url: string) => ofetch<string>(url, { minVersion: 'TLSv1.3' });

export const getWithBrowser = async (url: string) => {
    const { page, destroy } = await getPlaywrightPage(url, {
        closeTimeout: 0,
        gotoConfig: { waitUntil: 'domcontentloaded', timeout: 60000 },
        onBeforeLoad: async (page) => {
            await page.route('**/*', (route) => (['document', 'script', 'fetch'].includes(route.request().resourceType()) ? route.continue() : route.abort()));
        },
    });

    try {
        await page.waitForFunction(() => document.querySelector('[data-testid^="item-"]') !== null, undefined, { timeout: 60000 });
        return await page.content();
    } finally {
        await destroy();
    }
};
