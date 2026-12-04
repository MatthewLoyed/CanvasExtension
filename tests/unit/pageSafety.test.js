const fs = require('fs');
const path = require('path');
const load = name => window.eval(fs.readFileSync(path.join(__dirname, '../../src/content', name), 'utf8'));

beforeAll(() => { load('api.js'); load('ui-builder.js'); });

test('quiz, LTI and New Quizzes launch pages are treated as assessment pages', () => {
    document.body.innerHTML = '';
    for (const p of ['/courses/1/quizzes/2', '/courses/1/quizzes/2/take', '/courses/1/external_tools/9']) {
        history.replaceState({}, '', p);
        expect(window.CanvasDownloader.isAssessmentPage()).toBe(true);
    }
    history.replaceState({}, '', '/courses/1/assignments/5');
    expect(window.CanvasDownloader.isAssessmentPage()).toBe(false);
    document.body.innerHTML = '<div class="tool_content_wrapper"><iframe id="tool_content_605" class="tool_launch"></iframe></div>';
    expect(window.CanvasDownloader.isAssessmentPage()).toBe(true);
    history.replaceState({}, '', '/courses/1/modules'); document.body.innerHTML = '';
    expect(window.CanvasDownloader.isAssessmentPage()).toBe(false);
});

test('file names from Canvas content are rendered as text, not HTML', () => {
    document.body.innerHTML = '<div id="cdl-toolbar"></div><span id="cdl-file-count"></span><div id="cdl-file-list"></div>';
    const evil = '"><img src=x id=pwn onerror=alert(1)>.pdf';
    window.CanvasDownloaderUI.renderFileList([{ href: 'https://s.edu/files/1"><b id=pwn2>', text: evil, type: '.pdf' }], null, null, null);
    expect(document.getElementById('pwn')).toBeNull();
    expect(document.getElementById('pwn2')).toBeNull();
    expect(document.querySelector('.cdl-file-name').title).toBe(evil);
});
