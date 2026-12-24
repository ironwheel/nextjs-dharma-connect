/**
 * @file apps/student-dashboard/components/emailLinks.ts
 * @description Helpers for pulling links out of embedded email HTML.
 */

const ZOOM_URL_RE = /https?:\/\/(?:[\w-]+\.)*zoom(?:gov)?\.(?:us|com)\/[^\s"'<>)]+/gi;

// Paths that identify a meeting/webinar link, as opposed to e.g. a help or recording page
const MEETING_PATH_RE = /^\/(?:j|w|wc\/join|my|s)\//i;

/**
 * Returns the Zoom meeting link found in the email HTML, or null.
 * Prefers a link with a meeting path (/j/, /w/, /my/ ...) over any other Zoom URL.
 */
export const findZoomLinkInEmailHtml = (html: string): string | null => {
    const candidates: string[] = [];
    for (const match of Array.from(html.matchAll(ZOOM_URL_RE))) {
        // hrefs carry HTML-escaped ampersands (query strings such as ?pwd=...&from=...)
        const url = match[0].replace(/&amp;/gi, '&').replace(/[.,;]+$/, '');
        if (!candidates.includes(url)) candidates.push(url);
    }
    if (!candidates.length) return null;

    const isMeeting = (url: string) => {
        try {
            return MEETING_PATH_RE.test(new URL(url).pathname);
        } catch {
            return false;
        }
    };
    return candidates.find(isMeeting) ?? candidates[0];
};

/**
 * Points an event's registration links in embedded email HTML at the given link.
 *
 * Emails sent while an event used the v1 registration app carry hard-coded v1 links, which stop
 * working once the event moves to registration v2. A registration link is recognised by its query
 * string (both pid and this event's aid), so links to other events, the dashboard and the
 * unsubscribe page are left alone.
 */
export const rewriteRegistrationLinks = (html: string, aid: string, link: string): string => {
    if (!aid) return html;
    return html.replace(/(\bhref\s*=\s*)(["'])(.*?)\2/gi, (whole, prefix, quote, href) => {
        const queryStart = href.indexOf('?');
        if (queryStart < 0) return whole;
        const query = new URLSearchParams(href.slice(queryStart + 1).replace(/&amp;/gi, '&'));
        if (!query.has('pid') || query.get('aid') !== aid) return whole;
        return `${prefix}${quote}${link.replace(/&/g, '&amp;')}${quote}`;
    });
};
