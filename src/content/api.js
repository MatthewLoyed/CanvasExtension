/**
 * api.js
 * Extracted Canvas API resolution logic.
 */

window.CanvasDownloader = window.CanvasDownloader || {};
window.CanvasDownloader.DEBUG = false; // Toggle to true to see download pipeline logs

// Canvas breadcrumbs differ across themes and may use an ordered list or
// omit the Dashboard crumb. Find the course link instead of a fixed index.
window.CanvasDownloader.getCourseName = function () {
    const courseId = window.CanvasDownloader.extractCourseId();
    const cleanText = element => (element?.textContent || '').trim().replace(/\s+/g, ' ');
    const breadcrumbs = document.querySelector('#breadcrumbs, nav[aria-label="breadcrumbs"]');
    if (breadcrumbs) {
        for (const link of breadcrumbs.querySelectorAll('a[href]')) {
            try {
                const url = new URL(link.getAttribute('href'), window.location.href);
                if (url.origin === window.location.origin &&
                    url.pathname.replace(/\/$/, '') === `/courses/${courseId}`) {
                    const name = cleanText(link);
                    if (name) return name;
                }
            } catch { /* Ignore malformed breadcrumb links. */ }
        }
        // On a course home page the course crumb may be plain text.
        const crumbs = [...breadcrumbs.querySelectorAll('li')]
            .map(cleanText).filter(text => text && !/^(dashboard|courses|modules|files|assignments|home)$/i.test(text));
        if (crumbs.length) return crumbs[0];
    }
    const title = document.title.trim();
    const parts = title.split(/\s*:\s*/);
    if (parts.length > 1 && parts[1]) return parts[1];
    if (courseId && title && !/^(canvas|modules|files|assignments)$/i.test(title)) return title;
    return courseId ? `Canvas_Course_${courseId}` : 'Canvas_Files';
};

// Canvas exposes one file through course, preview and download URLs. Keep
// the first usable URL (including its verifier), but identify it by origin/id.
window.CanvasDownloader.getResourceKey = function (href) {
    try {
        const url = new URL(href, window.location.href);
        const file = url.pathname.match(/\/(?:api\/v1\/)?files\/(\d+)(?:\/download|\/preview)?\/?$/);
        const preview = /\/files\/?$/.test(url.pathname) && url.searchParams.get('preview');
        if (file || (preview && /^\d+$/.test(preview))) {
            return `${url.origin}/files/${file ? file[1] : preview}`;
        }
        url.hash = '';
        return url.href;
    } catch {
        return href;
    }
};

window.CanvasDownloader.uniqueFiles = function (files, hrefOf = file => file.href) {
    const seen = new Set();
    return files.filter(file => {
        const key = window.CanvasDownloader.getResourceKey(hrefOf(file));
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
};

// ============================================================
// Shared Filename Utilities
// Used by both content.js (surface scrape) and api.js (deep scan)
// ============================================================

/**
 * Check if link text is generic/unhelpful and shouldn't be used as a filename.
 * Examples: "PDF", "Download", "Click Here", "File", ".docx", "Word Document"
 *
 * @param {string} text - The link's display text.
 * @returns {boolean} True if the text is generic.
 */
window.CanvasDownloader.isGenericLinkText = function (text) {
    if (!text) return true;
    const t = text.trim().toLowerCase();
    if (t.length === 0) return true;

    const GENERIC_PATTERNS = [
        /^\.?pdf$/,
        /^\.?docx?$/,
        /^\.?pptx?$/,
        /^\.?xlsx?$/,
        /^\.?zip$/,
        /^\.?txt$/,
        /^download$/,
        /^download file$/,
        /^click here$/,
        /^here$/,
        /^link$/,
        /^file$/,
        /^view$/,
        /^open$/,
        /^word\s*doc(ument)?$/,
        /^powerpoint$/,
        /^spreadsheet$/,
        /^no text$/,
        /^unknown file$/
    ];

    return GENERIC_PATTERNS.some(p => p.test(t));
};

/**
 * Extract a human-readable filename from a URL path.
 * Strips trailing "/download", removes query/hash, decodes URI components,
 * and replaces underscores/hyphens with spaces for readability.
 *
 * @param {string} href - The absolute URL.
 * @returns {string|null} A cleaned filename, or null if nothing useful found.
 */
window.CanvasDownloader.extractFilenameFromUrl = function (href) {
    try {
        const u = new URL(href);
        let path = u.pathname;

        // Strip trailing /download
        path = path.replace(/\/download\/?$/, '');

        // Get the last segment
        const segments = path.split('/').filter(Boolean);
        if (segments.length === 0) return null;

        let lastSegment = segments[segments.length - 1];

        // Skip if it's just a numeric ID (e.g., /files/12345)
        if (/^\d+$/.test(lastSegment)) return null;

        // Decode URI component (e.g., %20 → space)
        lastSegment = decodeURIComponent(lastSegment);

        // If it has a file extension, keep it as-is (just clean up separators)
        // Otherwise return null — it's not a useful filename
        if (!/\.[a-z0-9]{2,5}$/i.test(lastSegment)) return null;

        return lastSegment;
    } catch (e) {
        return null;
    }
};

/**
 * Map a MIME Content-Type to a file extension.
 * Used to resolve the actual type when the parser only detected 'file'.
 *
 * @param {string} contentType - The Content-Type header value (e.g., 'application/pdf').
 * @returns {string|null} The extension (e.g., '.pdf') or null if unmapped.
 */
window.CanvasDownloader.mimeToExtension = function (contentType) {
    if (!contentType) return null;
    const mime = contentType.split(';')[0].trim().toLowerCase();

    const MIME_MAP = {
        'application/pdf': '.pdf',
        'application/msword': '.doc',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
        'application/vnd.ms-powerpoint': '.ppt',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
        'application/vnd.ms-excel': '.xls',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
        'application/zip': '.zip',
        'application/x-zip-compressed': '.zip',
        'text/plain': '.txt',
    };

    return MIME_MAP[mime] || null;
};

window.CanvasDownloader.transformDownloadUrl = function (urlStr) {
    try {
        const u = new URL(urlStr);
        // Dynamic: a Canvas link is one on the same hostname as the current page
        const isCanvasLink = u.hostname === window.location.hostname;

        if (!isCanvasLink) return { url: urlStr, isExternal: true };

        // --- NEW FIX FOR MODULE LINKS ---
        if (u.searchParams.has('module_item_id')) {
            u.searchParams.delete('module_item_id');
        }
        // --------------------------------

        if (u.pathname.includes('/files')) {
            const verifier = u.searchParams.get('verifier');
            const previewId = u.searchParams.get('preview');

            // Handle "Preview" wrapper links
            if (u.pathname.endsWith('/files') && previewId) {
                u.pathname += `/${previewId}/download`;
                u.searchParams.delete('preview');
                u.searchParams.delete('wrap');
            } else {
                // Handle standard file links
                u.searchParams.delete('wrap');
                u.searchParams.delete('preview');
                if (!u.pathname.endsWith('/download')) {
                    u.pathname = u.pathname.replace(/\/+$/, '') + '/download';
                }
            }

            if (verifier) u.searchParams.set('verifier', verifier);

            // Force the "File Read" download mode
            u.searchParams.set('download_frd', '1');

            return { url: u.href, isExternal: false };
        }
        return { url: u.href, isExternal: false };
    } catch (e) {
        return { url: urlStr, isExternal: false };
    }
};

window.CanvasDownloader.resolveFileUrl = async function (file) {
    try {
        const u = new URL(file.href);

        // Already a direct CDN link
        if (file.href.includes('canvas-user-content.com')) {
            if (window.CanvasDownloader.DEBUG) console.log(`[CDL resolve] CDN link, using directly: ${file.href.substring(0, 60)}`);
            return file.href;
        }

        // Canvas API strategy for /files/ URLs
        const fileIdMatch = u.pathname.match(/\/files\/(\d+)/);
        if (fileIdMatch && u.origin === window.location.origin) { // other sites: plain link
            const fileId = fileIdMatch[1];
            const apiUrl = `${u.origin}/api/v1/files/${fileId}`;
            try {
                const response = await fetch(apiUrl, { credentials: 'include' });
                if (response.ok) {
                    const data = await response.json();

                    file.isCanvasFile = true;
                    file.contentType = data['content-type'] || '';
                    file.allowHtml = /text\/html|application\/xhtml\+xml/i.test(file.contentType);
                    file.resolvedName = data.display_name || data.filename || file.text;
                    const metadataExt = data.filename?.match(/\.([a-z0-9]{1,10})$/i);
                    file.resolvedType = metadataExt ? '.' + metadataExt[1].toLowerCase() :
                        (window.CanvasDownloader.mimeToExtension(file.contentType) || file.type);

                    if (data.url) {
                        if (window.CanvasDownloader.DEBUG) console.log(`[CDL resolve] Canvas API OK for file ${fileId}: ${data.url.substring(0, 60)}...`);
                        return data.url;
                    }
                    if (window.CanvasDownloader.DEBUG) console.warn(`[CDL resolve] Canvas API OK but no URL in response for file ${fileId}:`, data);
                } else {
                    if (window.CanvasDownloader.DEBUG) console.warn(`[CDL resolve] Canvas API HTTP ${response.status} for file ${fileId}`);
                }
            } catch (e) {
                if (window.CanvasDownloader.DEBUG) console.warn(`[CDL resolve] Canvas API fetch error for file ${fileId}:`, e.message);
            }
            return null; // Strict: if Canvas API fails, don't risk .htm
        }

        // External files: if URL already has a known file extension, use it directly.
        // HEAD requests to external servers often time out or get blocked (CORS).
        const KNOWN_EXT = /\.(pdf|docx?|pptx?|xlsx?|zip|txt)(\?|#|$)/i;
        if (KNOWN_EXT.test(u.pathname)) {
            if (window.CanvasDownloader.DEBUG) console.log(`[CDL resolve] External URL has known extension, using directly: ${u.href.substring(0, 80)}`);
            return u.href;
        }

        // For URLs without a clear extension, do a HEAD check to see if it's a file or HTML
        if (window.CanvasDownloader.DEBUG) console.log(`[CDL resolve] External/non-file URL, trying HEAD: ${u.href.substring(0, 80)}`);
        try {
            const response = await fetch(u.href, { method: 'HEAD', credentials: 'include' });
            if (!response.ok) {
                if (window.CanvasDownloader.DEBUG) console.warn(`[CDL resolve] HEAD failed HTTP ${response.status}: ${u.href.substring(0, 80)}`);
                return null;
            }
            const type = response.headers.get('Content-Type');
            if (window.CanvasDownloader.DEBUG) console.log(`[CDL resolve] HEAD OK, Content-Type: ${type}`);
            if (type && type.includes('text/html')) {
                if (window.CanvasDownloader.DEBUG) console.log(`[CDL resolve] HTML page, trying to unpack...`);
                return await window.CanvasDownloader.unpackIntermediatePage(u.href);
            }
            // Refine type from Content-Type header for external files
            if (file.type === 'file' && type) {
                const mimeExt = window.CanvasDownloader.mimeToExtension(type);
                if (mimeExt) {
                    file.resolvedType = mimeExt;
                }
            }
            return u.href;
        } catch (e) {
            if (window.CanvasDownloader.DEBUG) console.warn(`[CDL resolve] HEAD fetch error: ${e.message} for ${u.href.substring(0, 80)}`);
            return null;
        }
    } catch (e) {
        if (window.CanvasDownloader.DEBUG) console.warn(`[CDL resolve] URL parse error: ${e.message} for ${file.href}`);
        return null;
    }
};

window.CanvasDownloader.unpackIntermediatePage = async function (wrapperUrl) {
    try {
        const response = await fetch(wrapperUrl, { credentials: 'include' });
        const html = await response.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const selectors = [
            'a[href$=".pdf"]', 'a[href$=".docx"]', 'a[href$=".pptx"]',
            'a[href$=".zip"]', 'a[href$=".xlsx"]',
            'a[href*="/files/"][href*="/download"]',
            'a.download-button', '.instructure_file_link', '#download_url'
        ];
        for (const selector of selectors) {
            const link = doc.querySelector(selector);
            if (link && link.getAttribute('href')) {
                const absolute = new URL(link.getAttribute('href'), wrapperUrl).href;
                if (absolute !== wrapperUrl) return absolute;
            }
        }
        return null;
    } catch (e) {
        return null;
    }
};

// ============================================================
// Deep Scan — Phase 1: API Module Fetching
// These functions are isolated and not called by existing code.
// They provide the foundation for the Deep Scan feature.
// ============================================================

/**
 * Extract the Canvas course ID from the current page.
 * Tries URL path first, then falls back to Canvas ENV object.
 * 
 * @returns {string|null} The course ID, or null if not on a course page.
 */
window.CanvasDownloader.extractCourseId = function () {
    // Strategy 1: Parse from URL path (most reliable)
    const match = window.location.pathname.match(/\/courses\/(\d+)/);
    if (match) return match[1];

    // Strategy 2: Canvas ENV object (set on every Canvas page)
    if (typeof window.ENV !== 'undefined' && window.ENV.COURSE_ID) {
        return String(window.ENV.COURSE_ID);
    }

    return null;
};

/**
 * Quiz, exam and LTI tool pages (incl. New Quizzes) use full-height layouts and
 * must never receive injected UI.
 */
window.CanvasDownloader.isAssessmentPage = function () {
    return /^\/courses\/\d+\/(?:quizzes|external_tools|lti)(?:\/|$)/.test(window.location.pathname) ||
        !!document.querySelector('iframe.tool_launch, iframe[id^="tool_content"], form[id^="tool_form"], .tool_content_wrapper');
};

/**
 * Generic paginated Canvas API fetcher.
 * Follows Link headers to collect all pages of results.
 * Includes rate-limit awareness via X-Rate-Limit-Remaining header.
 * 
 * @param {string} url - The initial API URL (with query params).
 * @param {number} delayMs - Delay between paginated requests (default 800ms).
 * @param {function|null} onProgress - Optional callback(pageNumber) for progress.
 * @returns {Promise<Array>} All results concatenated across pages.
 */
window.CanvasDownloader.fetchCanvasApi = async function (url, delayMs = 800, onProgress = null) {
    const allResults = [];
    let nextUrl = url;
    let pageNum = 0;
    const visited = new Set();

    while (nextUrl) {
        const parsed = new URL(nextUrl, url);
        if (parsed.origin !== window.location.origin) throw new Error('Unexpected Canvas pagination origin');
        if (visited.has(parsed.href)) throw new Error('Canvas pagination repeated a page');
        visited.add(parsed.href);
        pageNum++;
        if (onProgress) onProgress(pageNum);

        let response;
        for (let attempt = 0; attempt < 4; attempt++) {
            // Retry rate limits, transient server errors and network blips.
            try {
                response = await fetch(parsed.href, { credentials: 'include' });
            } catch (networkError) {
                if (attempt === 3) throw networkError;
                await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
                continue;
            }
            if ((response.status !== 429 && response.status < 500) || attempt === 3) break;
            const retryAfter = Math.min(30, Math.max(1, Number(response.headers.get('Retry-After')) || (response.status === 429 ? 5 : attempt + 1)));
            await new Promise(resolve => setTimeout(resolve, retryAfter * 1000));
        }

        if (!response.ok) {
            const error = new Error(`Canvas API returned ${response.status}. Please retry the scan.`);
            error.status = response.status;
            throw error;
        }

        // Check remaining rate limit budget
        const remaining = response.headers.get('X-Rate-Limit-Remaining');
        if (remaining !== null && parseFloat(remaining) < 50) {
            console.warn(`[Canvas Downloader] Rate limit low (${remaining}). Adding extra delay.`);
            await new Promise(resolve => setTimeout(resolve, 3000));
        }

        const data = await response.json();

        if (Array.isArray(data)) {
            allResults.push(...data);
        } else {
            allResults.push(data);
        }

        // Parse Link header for next page
        nextUrl = parseLinkHeader(response.headers.get('Link'));

        // Rate-limit delay between pages
        if (nextUrl) {
            await new Promise(resolve => setTimeout(resolve, delayMs));
        }
    }

    return allResults;
};

/**
 * Parse the Link header to extract the "next" page URL.
 * Canvas returns: <https://...?page=2&per_page=50>; rel="next", ...
 * 
 * @param {string|null} linkHeader - The raw Link header value.
 * @returns {string|null} The next page URL, or null if no more pages.
 */
function parseLinkHeader(linkHeader) {
    if (!linkHeader) return null;

    const parts = linkHeader.split(',');
    for (const part of parts) {
        const match = part.match(/<([^>]+)>;\s*rel="next"/);
        if (match) return match[1];
    }

    return null;
}

/**
 * Fetch all modules and their items for a course.
 * Uses the Canvas Modules API with include[]=items and include[]=content_details.
 * 
 * @param {string} courseId - The Canvas course ID.
 * @param {function|null} onProgress - Optional callback(pageNumber) for progress.
 * @returns {Promise<Array>} Array of module objects, each with an `items` array.
 */
window.CanvasDownloader.fetchCourseModules = async function (courseId, onProgress = null) {
    const origin = window.location.origin;
    const url = `${origin}/api/v1/courses/${courseId}/modules?include[]=items&include[]=content_details&per_page=50`;

    const modules = await window.CanvasDownloader.fetchCanvasApi(url, 150, onProgress);
    // Canvas omits `items` for modules with many items; fetch those lists separately.
    for (const mod of modules) {
        if (Array.isArray(mod.items) && mod.items.length >= (mod.items_count || 0)) continue;
        if (mod.state === 'locked' || mod.locked_for_user) continue;
        try {
            mod.items = await window.CanvasDownloader.fetchCanvasApi(
                `${origin}/api/v1/courses/${courseId}/modules/${mod.id}/items?include[]=content_details&per_page=50`, 150);
        } catch (error) {
            if (error.status !== 403 && error.status !== 404) throw error;
            mod.items = mod.items || [];
        }
    }
    return modules;
};

/**
 * Categorize module items by type into actionable buckets.
 * This tells the deep scan which items to fetch further and which to skip.
 * 
 * @param {Array} modules - Array of module objects from fetchCourseModules().
 * @returns {Object} { files: [...], pages: [...], skipped: [...] }
 *   - files: items of type "File" (can be downloaded directly via content_id)
 *   - pages: items of type "Page" (need body fetched to find embedded file links)
 *   - skipped: items of other types (SubHeader, ExternalUrl, ExternalTool, etc.)
 */
window.CanvasDownloader.categorizeModuleItems = function (modules) {
    const result = { files: [], pages: [], skipped: [] };

    for (const mod of modules) {
        const items = mod.items || [];
        for (const item of items) {
            const enrichedItem = {
                ...item,
                moduleName: mod.name || 'Unknown Module',
                moduleId: mod.id
            };

            switch (item.type) {
                case 'File':
                    result.files.push(enrichedItem);
                    break;
                case 'Page':
                    result.pages.push(enrichedItem);
                    break;
                default:
                    result.skipped.push(enrichedItem);
                    break;
            }
        }
    }

    return result;
};

// ============================================================
// Deep Scan — Phase 2: Page Body Parsing
// These functions fetch Canvas Page content and extract file links.
// ============================================================

/**
 * Fetch the HTML body of a single Canvas wiki page via the Pages API.
 * 
 * @param {string} courseId - The Canvas course ID.
 * @param {string} pageUrl - The page URL slug (e.g., 'day-1-course-introduction-and-operating-systems-overview').
 * @returns {Promise<{title: string, body: string}|null>} Page data with title and HTML body, or null on error.
 */
window.CanvasDownloader.fetchPageBody = async function (courseId, pageUrl) {
    const origin = window.location.origin;
    const apiUrl = `${origin}/api/v1/courses/${courseId}/pages/${encodeURIComponent(pageUrl)}`;

    try {
        const data = (await window.CanvasDownloader.fetchCanvasApi(apiUrl, 0))[0];
        return { title: data.title || '', body: data.body || '' };
    } catch (e) {
        if (e.status === 403 || e.status === 404) return null;
        throw e;
    }
};

/**
 * Parse an HTML body string and extract all downloadable file links.
 * Uses selectors consistent with the existing unpackIntermediatePage() approach,
 * plus additional patterns for Canvas page body content (tables, inline links).
 * 
 * @param {string} htmlBody - The raw HTML body content from a Canvas page.
 * @param {string} baseUrl - The base URL to resolve relative links against.
 * @returns {Array<{href: string, text: string, type: string}>} Discovered file references.
 */
window.CanvasDownloader.parsePageBodyForFiles = function (htmlBody, baseUrl) {
    if (!htmlBody) return [];

    const doc = new DOMParser().parseFromString(htmlBody, 'text/html');
    const results = [];
    const seenHrefs = new Set();

    const TARGET_EXTENSIONS = ['.pdf', '.docx', '.pptx', '.zip', '.xlsx', '.txt', '.doc', '.ppt', '.xls'];

    // Collect all <a> tags in the page body
    const allLinks = doc.querySelectorAll('a[href]');

    for (const link of allLinks) {
        const rawHref = link.getAttribute('href');
        if (!rawHref) continue;

        let absoluteHref;
        try {
            absoluteHref = new URL(rawHref, baseUrl).href;
        } catch (e) {
            continue; // Skip malformed URLs
        }

        // Skip obvious non-file links
        const lowerHref = absoluteHref.toLowerCase();
        if (lowerHref.includes('javascript:') || lowerHref.includes('mailto:')) continue;

        // Determine if this is a downloadable file
        const fileType = detectFileType(absoluteHref, link, TARGET_EXTENSIONS);
        if (!fileType) continue;

        // Deduplicate by href
        if (seenHrefs.has(absoluteHref)) continue;
        seenHrefs.add(absoluteHref);

        // Extract display text — fall back to URL filename if text is generic
        let text = link.textContent?.trim() || link.getAttribute('title') || 'Unknown File';
        if (window.CanvasDownloader.isGenericLinkText(text)) {
            text = window.CanvasDownloader.extractFilenameFromUrl(absoluteHref) || text;
        }

        results.push({
            href: absoluteHref,
            text: text,
            type: fileType
        });
    }

    return results;
};

/**
 * Detect whether a link points to a downloadable file.
 * Returns the file extension type or null if not a file.
 * 
 * @param {string} href - The absolute URL.
 * @param {Element} linkElement - The <a> DOM element.
 * @param {Array<string>} extensions - Target file extensions to match.
 * @returns {string|null} The file type (e.g., '.pdf') or null.
 */
function detectFileType(href, linkElement, extensions) {
    const lowerHref = href.toLowerCase();
    const linkText = (linkElement.textContent || '').toLowerCase();
    const titleAttr = (linkElement.getAttribute('title') || '').toLowerCase();

    // Check: extension at the end of the URL path (not anywhere, e.g. "pdfdrive.com")
    let lowerPath = lowerHref;
    try { lowerPath = new URL(href, window.location.href).pathname.toLowerCase(); } catch { /* use raw href */ }
    for (const ext of extensions) {
        if (lowerPath.endsWith(ext)) return ext;
    }

    // Check: Canvas /files/ path
    if (lowerHref.includes('/files/') && !lowerHref.includes('/folder')) {
        // Try to detect extension from link text or title
        for (const ext of extensions) {
            if (linkText.includes(ext) || titleAttr.includes(ext)) return ext;
        }
        return 'file'; // Generic file type for /files/ links
    }

    // Check: instructure_file_link class (Canvas-specific)
    if (linkElement.classList.contains('instructure_file_link') ||
        linkElement.classList.contains('instructure_scribd_file')) {
        for (const ext of extensions) {
            if (linkText.includes(ext) || titleAttr.includes(ext) || lowerHref.includes(ext)) return ext;
        }
        return 'file';
    }

    // Check: extension in link text or title
    for (const ext of extensions) {
        if (linkText.includes(ext) || titleAttr.includes(ext)) return ext;
    }

    return null;
}

// Test-only export — `module` is undefined in the browser content-script
// context, so this is inert there and only active under Node/Jest.
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { detectFileType };
}

/**
 * Resolve unknown file types in parallel via Canvas API.
 * For files detected as generic 'file', fetches metadata to get the real extension and display name.
 *
 * @param {Array} enrichedFiles - Array of enriched file objects to resolve.
 * @returns {Promise<void>} Mutates the file objects in place.
 */
async function resolveFileTypesBatch(enrichedFiles) {
    const unknowns = enrichedFiles.filter(f => {
        if (f.type !== 'file') return false;
        const match = f._originalHref?.match(/\/files\/(\d+)/) || f.href.match(/\/files\/(\d+)/);
        return !!match;
    });

    if (unknowns.length === 0) return;

    await Promise.all(unknowns.map(async (enriched) => {
        const fileIdMatch = (enriched._originalHref || enriched.href).match(/\/files\/(\d+)/);
        if (!fileIdMatch) return;

        try {
            const apiUrl = `${window.location.origin}/api/v1/files/${fileIdMatch[1]}`;
            const resp = await fetch(apiUrl, { credentials: 'include' });
            if (resp.ok) {
                const data = await resp.json();
                const mimeExt = window.CanvasDownloader.mimeToExtension(data['content-type']);
                if (mimeExt) {
                    enriched.type = mimeExt;
                }
                if (enriched.type === 'file' && data.filename) {
                    const fnMatch = data.filename.match(/\.([a-z0-9]{2,5})$/i);
                    if (fnMatch) enriched.type = '.' + fnMatch[1].toLowerCase();
                }
                if (data.display_name && window.CanvasDownloader.isGenericLinkText(enriched.text)) {
                    enriched.text = data.display_name;
                }
            }
        } catch (e) {
            // API failed — keep 'file' type, not critical
        }
    }));
}

/**
 * Orchestrate deep scanning all Page-type module items.
 * Fetches pages in parallel batches for speed, with rate-limit awareness.
 * 
 * @param {string} courseId - The Canvas course ID.
 * @param {Array} pageItems - Array of Page-type module items from categorizeModuleItems().
 * @param {number} delayMs - Delay between batch cycles (default 150ms). Kept for rate-limit safety.
 * @param {function|null} onProgress - Optional callback({current, total, pageTitle}) for progress.
 * @param {function|null} onFilesFound - Optional callback(newFiles) for streaming results.
 * @returns {Promise<Array>} Array of discovered file objects with source metadata.
 */
window.CanvasDownloader.deepScanPages = async function (courseId, pageItems, delayMs = 150, onProgress = null, onFilesFound = null) {
    const CONCURRENCY = 3; // Fetch 3 pages at a time
    const allFiles = [];
    let completed = 0;

    /**
     * Process a single page item — fetch body, parse for files, resolve types.
     * @returns {Promise<Array>} Enriched files found on this page.
     */
    async function processPage(pageItem) {
        const pageUrl = pageItem.page_url;
        if (!pageUrl) {
            console.warn(`[Canvas Downloader] Page item "${pageItem.title}" has no page_url, skipping.`);
            return [];
        }

        const pageData = await window.CanvasDownloader.fetchPageBody(courseId, pageUrl);
        if (!pageData || !pageData.body) return [];

        const baseUrl = `${window.location.origin}/courses/${courseId}/pages/${pageUrl}`;
        const files = window.CanvasDownloader.parsePageBodyForFiles(pageData.body, baseUrl);

        // Enrich each file with source metadata
        const enrichedFiles = files.map(file => ({
            ...file,
            _originalHref: file.href, // Keep original for type resolution
            href: window.CanvasDownloader.transformDownloadUrl(file.href).url,
            source: 'deep',
            parentPage: pageItem.title,
            moduleName: pageItem.moduleName,
            moduleId: pageItem.moduleId,
            courseName: pageItem.moduleName
        }));

        // Resolve unknown types in parallel for this batch of files
        await resolveFileTypesBatch(enrichedFiles);

        // Clean up internal property
        enrichedFiles.forEach(f => delete f._originalHref);

        return enrichedFiles;
    }

    // Process pages in parallel batches of CONCURRENCY
    for (let i = 0; i < pageItems.length; i += CONCURRENCY) {
        const batch = pageItems.slice(i, i + CONCURRENCY);

        // Report progress for the first item in this batch
        if (onProgress) {
            onProgress({ current: i + 1, total: pageItems.length, pageTitle: batch[0].title });
        }

        // Fetch all pages in this batch concurrently
        // One failing page must not abort the rest of the scan.
        const batchResults = await Promise.all(batch.map(page => processPage(page).catch(error => {
            console.warn('[Canvas Downloader] Skipping page after error:', error);
            return [];
        })));

        // Collect results and stream to caller
        for (const enrichedFiles of batchResults) {
            completed++;
            if (enrichedFiles.length > 0) {
                allFiles.push(...enrichedFiles);
                if (onFilesFound) {
                    onFilesFound(enrichedFiles);
                }
            }
        }

        // Update progress after batch completes
        if (onProgress) {
            onProgress({ current: Math.min(i + CONCURRENCY, pageItems.length), total: pageItems.length, pageTitle: batch[batch.length - 1].title });
        }

        // Small delay between batches for rate-limit safety
        if (i + CONCURRENCY < pageItems.length) {
            await new Promise(resolve => setTimeout(resolve, delayMs));
        }
    }

    return allFiles;
};
